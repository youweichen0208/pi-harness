"""Optional in-memory HTTPX wrappers for finite GET responses."""
import asyncio
import concurrent.futures
import threading
import time
from dataclasses import dataclass

from ._models import Headers, Request, Response
from ._transports.base import AsyncBaseTransport, BaseTransport

def directives(headers):
	parts = (value.strip().lower().partition("=") for value in headers.get("cache-control", "").split(","))
	return {name.strip(): value.strip().strip('"') for name, _, value in parts}

def select(req):
	if req.method != "GET" or "no-store" in directives(req.headers):
		return None
	if any(k in req.headers for k in ("authorization", "cookie", "range")) or any(k.startswith("if-") for k in req.headers):
		return None
	return (str(req.url), req.headers.get("accept"), req.headers.get("accept-language"))

@dataclass(frozen=True)
class Item:
	status: int
	headers: Headers
	body: bytes
	deadline: float

	def clone(self):
		return Response(self.status, headers=self.headers.raw, content=self.body)

def conditional(req, entry):
	if not entry or "etag" not in entry.headers:
		return req
	headers = Headers(req.headers)
	headers["If-None-Match"] = entry.headers["etag"]
	return Request(req.method, req.url, headers=headers, stream=req.stream, extensions=req.extensions.copy())

class Store:
	def __init__(self, clock):
		self.clock = clock
		self.lock = threading.RLock()
		self.entries = {}
		self.flights = {}

	def invalidate(self, req, resp):
		if req.method in {"POST", "DELETE", "PUT", "PATCH"} and resp.is_success:
			with self.lock:
				for table in [self.entries, self.flights]:
					for key in list(table):
						if key[0] == str(req.url):
							del table[key]
		return resp

	def acquire(self, key):
		with self.lock:
			old = self.entries.get(key)
			if old and old.deadline > self.clock():
				return old, None, False
			if key in self.flights:
				return old, self.flights[key], False
			future = concurrent.futures.Future()
			self.flights[key] = future
			return old, future, True

	def release(self, key, future):
		with self.lock:
			if self.flights.get(key) is future:
				del self.flights[key]

	def publish(self, key, future, old, resp):
		status, headers, body = resp.status_code, Headers(resp.headers), resp.content
		if old and status == 304:
			headers = Headers(old.headers)
			headers.update(resp.headers)
			status, body = old.status, old.body
		d = directives(headers)
		vary = {key.strip().lower() for key in headers.get("vary", "").split(",") if key.strip()}
		ttl = d.get("max-age", "")
		safe = status == 200 and ttl.isdecimal() and "set-cookie" not in headers and not (
			{"no-cache", "private", "no-store"} & d.keys() or vary - {"accept", "accept-language"})
		item = Item(status, headers, body, self.clock() + (int(ttl) if safe else 0))
		with self.lock:
			if self.flights.get(key) is future:
				self.entries.pop(key, None)
				if safe:
					self.entries[key] = item
			future.set_result(item)

class CacheTransport(BaseTransport):
	def __init__(self, inner, *, clock=time.monotonic):
		self.inner, self.store = inner, Store(clock)

	def handle_request(self, request):
		key = select(request)
		if key is None:
			return self.store.invalidate(request, self.inner.handle_request(request))
		old, f, leader = self.store.acquire(key)
		if f is None:
			return old.clone()
		if leader:
			try:
				response = self.inner.handle_request(conditional(request, old))
				try:
					response.read()
					self.store.publish(key, f, old, response)
				finally:
					response.close()
			except BaseException as exc:
				if not f.done():
					f.set_exception(exc)
				raise
			finally:
				self.store.release(key, f)
		return f.result().clone()

	def close(self):
		self.inner.close()

class AsyncCacheTransport(AsyncBaseTransport):
	def __init__(self, inner, *, clock=time.monotonic):
		self.inner, self.store = inner, Store(clock)

	async def handle_async_request(self, request):
		key = select(request)
		if key is None:
			return self.store.invalidate(request, await self.inner.handle_async_request(request))
		old, f, leader = self.store.acquire(key)
		if f is None:
			return old.clone()
		if leader:
			try:
				response = await self.inner.handle_async_request(conditional(request, old))
				try:
					await response.aread()
					self.store.publish(key, f, old, response)
				finally:
					await response.aclose()
			except BaseException as exc:
				if not f.done():
					f.set_exception(exc)
				raise
			finally:
				self.store.release(key, f)
		value = await asyncio.shield(asyncio.wrap_future(f))
		return value.clone()

	async def aclose(self):
		await self.inner.aclose()
