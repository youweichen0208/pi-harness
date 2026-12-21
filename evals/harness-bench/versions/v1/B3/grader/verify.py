import asyncio
import concurrent.futures as futures
import threading
import time
import httpx as h
from judge import check, finish

URL = "https://example.org/config?n=7"

def cache(inner, clock=time.monotonic, asynchronous=False):
	from httpx.cache import CacheTransport, AsyncCacheTransport
	cls = AsyncCacheTransport if asynchronous else CacheTransport
	return cls(h.MockTransport(inner), clock=clock)

def reply(body, **headers):
	return h.Response(200, content=str(body).encode(), headers={"cache-control": "max-age=20", **headers})

@check("compatibility", regression=True)
def normal_transport():
	with h.Client(transport=h.MockTransport(lambda req: reply(req.url.path))) as client:
		assert client.get(URL).text == "/config"

@check("identity")
def independent_reads():
	hits = []
	def origin(req):
		hits.append(req)
		return reply(len(hits), vary="Accept-Language, Accept", **{"x-result": "saved"})
	with h.Client(transport=cache(origin)) as a, h.Client(transport=cache(origin)) as b:
		old = a.get(URL)
		old.headers["x-result"] = "modified"
		old.close()
		r = a.get(URL)
		assert r is not old and r.headers["x-result"] == "saved" and r.text == "1" and r.status_code == 200
		assert r.request is not old.request
		for header in ({"accept-language": "fr"}, {"accept": "text/plain"}):
			assert a.get(URL, headers=header).text != "1"
		assert a.get(URL + "0").text == "4" and b.get(URL).text == "5"
		assert a.get(URL).text == "1" and len(hits) == 5

@check("directives")
def response_cache_policy():
	for headers in [
		{}, {"cache-control": "no-store, max-age=12"}, {"cache-control": "max-age=50, PRIVATE"},
		{"cache-control": "no-cache, max-age=90"}, {"cache-control": "max-age=60", "vary": "*"},
		{"cache-control": "max-age=60", "vary": "Accept, X-Trace"},
		{"cache-control": "max-age=60", "set-cookie": "s=1"},
	]:
		hits = []
		def origin(req):
			hits.append(req)
			return h.Response(200, content=b"default", headers=headers)
		with h.Client(transport=cache(origin)) as client:
			client.get(URL)
			client.get(URL)
			assert len(hits) == 2, headers
	hits = []
	def error(req):
		hits.append(req)
		return h.Response(503, headers={"cache-control": "max-age=40"})
	with h.Client(transport=cache(error)) as client:
		assert [client.get(URL).status_code for _ in range(2)] == [503, 503] and len(hits) == 2

@check("directives")
def request_bypass():
	hits = []
	def origin(req):
		hits.append(req)
		return reply(req.headers.get("authorization", str(len(hits))))
	with h.Client(transport=cache(origin)) as client:
		assert client.get(URL).text == "1"
		for key in ("Authorization", "Cookie", "Range", "If-None-Match", "If-Modified-Since", "cache-control"):
			val = "no-store" if key == "cache-control" else "special"
			assert client.get(URL, headers={key: val}).text != "1", key
		assert len(hits) == 7 and client.get(URL).text == "1"

@check("validation")
def stale_revalidation():
	now = [1]
	requests = []
	def origin(req):
		requests.append(req.headers.get("if-none-match"))
		if len(requests) == 2:
			return h.Response(304, headers={"cache-control": "max-age=30", "etag": '"b"', "x-check": "new"})
		return reply(len(requests), etag='"a"', **{"cache-control": "public, MAX-AGE = 10", "x-save": "old"})
	with h.Client(transport=cache(origin, lambda: now[0])) as client:
		client.get(URL)
		now[0] = 10
		assert client.get(URL).text == "1" and len(requests) == 1
		now[0] = 11
		r = client.get(URL)
		assert requests == [None, '"a"'] and r.status_code == 200 and r.text == "1"
		assert r.headers["x-check"] == "new" and r.headers["x-save"] == "old"
		assert "if-none-match" not in r.request.headers
		now[0] = 40
		assert client.get(URL).text == "1"
		now[0] = 41
		assert client.get(URL).text == "3" and requests[-1] == '"b"'
		assert client.get(URL).text == "3" and len(requests) == 3

@check("invalidation")
def unsafe_methods():
	for method in ("POST", "PUT", "DELETE", "PATCH"):
		n = []
		def origin(req):
			if req.method != "GET":
				return h.Response(400 if req.headers.get("x-fail") else 204)
			n.append(req)
			return reply(len(n))
		with h.Client(transport=cache(origin)) as client:
			def pair():
				return [client.get(URL, headers={"accept-language": lang}).text for lang in ["de", "es"]]
			assert pair() == ["1", "2"]
			client.request(method, URL, headers={"x-fail": "1"})
			assert pair() == ["1", "2"]
			client.request(method, URL)
			assert pair() == ["3", "4"]

@check("coalescing")
def simultaneous_threads():
	n, barrier = [], threading.Barrier(2)
	def origin(req):
		n.append(str(req.url))
		barrier.wait(timeout=3)
		time.sleep(.06)
		return reply(req.url.query.decode())
	with h.Client(transport=cache(origin)) as client, futures.ThreadPoolExecutor(max_workers=8) as pool:
		urls = [URL, URL + "8"] * 4
		responses = list(pool.map(client.get, urls))
		assert len(n) == 2 and len(set(map(id, responses))) == 8
		assert [r.text for r in responses] == ["n=7", "n=78"] * 4

@check("coalescing")
def failed_threads_retry():
	n = []
	def origin(req):
		n.append(req)
		if len(n) == 1:
			time.sleep(.12)
			raise h.ConnectError("offline")
		return reply("restored")
	with h.Client(transport=cache(origin)) as client, futures.ThreadPoolExecutor(max_workers=5) as pool:
		attempts = [pool.submit(client.get, URL) for _ in range(5)]
		assert all(isinstance(a.exception(timeout=3), h.ConnectError) for a in attempts)
		assert len(n) == 1 and client.get(URL).text == "restored" and len(n) == 2

@check("asyncio")
def concurrent_async_reads():
	async def main():
		entered, ready = asyncio.Event(), asyncio.Event()
		n, now = [], [0]
		async def origin(req):
			n.append(req)
			if len(n) <= 2:
				if len(n) == 2:
					entered.set()
				await ready.wait()
			await asyncio.sleep(.03)
			return reply(req.url.query.decode())
		async with h.AsyncClient(transport=cache(origin, lambda: now[0], True)) as client:
			jobs = [asyncio.create_task(client.get(u)) for u in [URL, URL + "9", URL, URL]]
			await asyncio.wait_for(entered.wait(), 2)
			jobs[2].cancel()
			await asyncio.gather(jobs[2], return_exceptions=True)
			ready.set()
			a, b, c = await asyncio.gather(jobs[0], jobs[1], jobs[3])
			assert len(n) == 2 and a.text == c.text == "n=7" and a is not c and b.text == "n=79"
			assert (await client.get(URL)).text == "n=7" and len(n) == 2
			now[0] = 20
			await asyncio.gather(*(client.get(URL) for _ in range(4)))
			assert len(n) == 3
	asyncio.run(asyncio.wait_for(main(), 5))

@check("asyncio")
def exception_fanout():
	async def main():
		n = []
		async def origin(req):
			n.append(req)
			await asyncio.sleep(.06)
			if len(n) == 1:
				raise h.ReadError("read")
			return reply("ok")
		async with h.AsyncClient(transport=cache(origin, asynchronous=True)) as client:
			results = await asyncio.gather(*(client.get(URL) for _ in range(3)), return_exceptions=True)
			assert len(n) == 1 and all(isinstance(r, h.ReadError) for r in results)
			assert (await client.get(URL)).text == "ok" and len(n) == 2
	asyncio.run(asyncio.wait_for(main(), 5))

@check("lifecycle")
def release_resources():
	from httpx.cache import CacheTransport, AsyncCacheTransport
	calls = []
	class Stream(h.SyncByteStream):
		def __iter__(self):
			yield b"abcd"
		def close(self):
			calls.append("stream")
	class Inner(h.BaseTransport):
		def handle_request(self, req):
			return h.Response(200, stream=Stream(), headers={"cache-control": "max-age=7"})
		def close(self):
			calls.append("inner")
	with h.Client(transport=CacheTransport(Inner())) as client:
		assert client.get(URL).text == client.get(URL).text == "abcd"
	assert calls == ["stream", "inner"]
	class AsyncInner(h.AsyncBaseTransport):
		async def aclose(self):
			calls.append("async")
	asyncio.run(AsyncCacheTransport(AsyncInner()).aclose())
	assert calls[-1] == "async"

finish()
