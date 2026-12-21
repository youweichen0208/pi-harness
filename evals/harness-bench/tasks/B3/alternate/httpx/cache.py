"""Per-URL variants, thread Events and shared asyncio Tasks."""
import asyncio
import threading
import time
import re
from collections import defaultdict
from copy import copy

from ._models import Headers, Response
from ._transports.base import AsyncBaseTransport, BaseTransport

def can_read(request):
	if request.method != "GET" or "no-store" in request.headers.get("cache-control", "").lower():
		return False
	return not any(h in {"cookie", "authorization", "range"} or h.startswith("if-") for h in request.headers)

def replay(data):
	status, raw, content, _ = data
	return Response(status, headers=list(raw), content=content)

class Variants:
	def __init__(self):
		self.live = {}
		self.pending = {}

	def find(self, req, now):
		variant = req.headers.get("accept"), req.headers.get("accept-language")
		saved = self.live.get(variant)
		return variant, saved, saved is not None and now < saved[3]

	def store(self, key, old, result, now):
		h = Headers(result.headers.raw)
		status, text = result.status_code, result.content
		if result.status_code == 304 and old:
			status, previous, text, _ = old
			h = Headers(previous)
			for name, value in result.headers.items():
				h[name] = value
		data = (status, h.raw, text, now)
		rules = {part.split("=")[0].strip().lower() for part in h.get("cache-control", "").split(",")}
		age = re.search(r'(?:^|,)\s*max-age\s*=\s*"?(\d+)"?\s*(?:,|$)', h.get("cache-control",""), re.I)
		allowed = all(v.strip().lower() in ("accept-language", "accept") for v in h.get_list("vary", split_commas=True))
		self.live.pop(key, None)
		if status == 200 and allowed and "set-cookie" not in h and age and rules.isdisjoint(["private", "no-store", "no-cache"]):
			self.live[key] = (status, h.raw, text, now + int(age.group(1)))
		return data

def outbound(request, old):
	if old and (tag := Headers(old[1]).get("etag")):
		request = copy(request)
		request.headers = Headers(request.headers)
		request.headers["If-None-Match"] = tag
	return request

class CacheTransport(BaseTransport):
	def __init__(self, inner, *, clock=time.monotonic):
		self.inner, self.now = inner, clock
		self.cache = defaultdict(Variants)
		self.mutex = threading.Lock()

	def handle_request(self, request):
		url = str(request.url)
		if not can_read(request):
			response = self.inner.handle_request(request)
			if request.method in ("POST","PUT","PATCH","DELETE") and 200 <= response.status_code < 300:
				with self.mutex:
					self.cache.pop(url, None)
			return response
		with self.mutex:
			bucket = self.cache[url]
			key, old, fresh = bucket.find(request, self.now())
			if fresh:
				return replay(old)
			if key in bucket.pending:
				event, result = bucket.pending[key]
				owner = False
			else:
				event, result = bucket.pending[key] = (threading.Event(), [])
				owner = True
		if owner:
			try:
				response = self.inner.handle_request(outbound(request, old))
				try:
					response.read()
				finally:
					response.close()
				with self.mutex:
					result.append(bucket.store(key, old, response, self.now()))
			except BaseException as err:
				result.append(err)
			finally:
				with self.mutex:
					del bucket.pending[key]
					event.set()
		event.wait()
		if isinstance(result[0], BaseException):
			raise result[0]
		return replay(result[0])

	def close(self):
		self.inner.close()

class AsyncCacheTransport(AsyncBaseTransport):
	def __init__(self, inner, *, clock=time.monotonic):
		self.inner, self.now = inner, clock
		self.cache = defaultdict(Variants)

	async def handle_async_request(self, request):
		url = str(request.url)
		if not can_read(request):
			response = await self.inner.handle_async_request(request)
			if request.method in ("POST","PUT","PATCH","DELETE") and response.is_success:
				self.cache.pop(url, None)
			return response
		bucket = self.cache[url]
		key, old, fresh = bucket.find(request, self.now())
		if fresh:
			return replay(old)
		async def load():
			try:
				item = await self.inner.handle_async_request(outbound(request, old))
				try:
					await item.aread()
				finally:
					await item.aclose()
				return bucket.store(key, old, item, self.now())
			finally:
				bucket.pending.pop(key, None)
		if key not in bucket.pending:
			bucket.pending[key] = asyncio.create_task(load())
		return replay(await asyncio.shield(bucket.pending[key]))

	async def aclose(self):
		await self.inner.aclose()
