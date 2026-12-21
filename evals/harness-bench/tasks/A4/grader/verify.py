import asyncio
import json
from collections.abc import AsyncIterator, Iterator
from datetime import date

from fastapi import BackgroundTasks, Depends, FastAPI, Response
from fastapi.testclient import TestClient
from pydantic import BaseModel, ValidationError
from judge import check, finish


class Item(BaseModel):
	value: int


@check("regression", True)
def ordinary_json_and_jsonl():
	app = FastAPI()

	@app.get("/ok")
	def ok():
		return {"ok": True}

	@app.get("/stream")
	def stream() -> Iterator[Item]:
		yield Item(value=2)

	client = TestClient(app)
	assert client.get("/ok").json() == {"ok": True}
	response = client.get("/stream")
	assert json.loads(response.text) == {"value": 2}
	assert "text/event-stream" not in response.headers["content-type"]


@check("encoding")
def framing():
	from fastapi.sse import format_sse_event
	encoded = format_sse_event(data_str="a\r\n文\nc", event="type", comment="abc\ndef", id="n", retry=0)
	assert encoded == ": abc\n: def\nevent: type\ndata: a\ndata: 文\ndata: c\nid: n\nretry: 0\n\n".encode()
	assert format_sse_event(comment="only") == b": only\n\n"


@check("encoding")
def illegal_fields():
	from fastapi.sse import ServerSentEvent
	for args in ({"id": "abc\0def"}, {"retry": -1}, {"data": 42, "raw_data": "text"}):
		try:
			ServerSentEvent(**args)
		except ValidationError:
			continue
		raise AssertionError("Invalid event accepted")
	assert ServerSentEvent(retry=0).retry == 0


@check("routing")
def synchronous_post_and_headers():
	from fastapi.sse import EventSourceResponse, ServerSentEvent
	from fastapi.responses import EventSourceResponse as exported
	assert exported is EventSourceResponse
	app = FastAPI()
	completed = []

	def prepare(response: Response, background_tasks: BackgroundTasks):
		response.headers["x-extra"] = "yes"
		background_tasks.add_task(completed.append, "complete")

	@app.post("/events", response_class=exported, dependencies=[Depends(prepare)])
	def emit() -> Iterator[ServerSentEvent]:
		yield ServerSentEvent(data=Item(value=5), event="hello", id="a1", retry=4)
		yield ServerSentEvent(raw_data="hi\nthere")
		yield ServerSentEvent(comment="done")

	response = TestClient(app).post("/events")
	assert response.status_code == 200
	assert response.headers["content-type"].startswith("text/event-stream")
	assert response.headers["cache-control"] == "no-cache"
	assert response.headers["x-accel-buffering"] == "no"
	assert response.headers["x-extra"] == "yes" and completed == ["complete"]
	first, second, third, tail = response.text.split("\n\n")
	lines = first.splitlines()
	assert lines[0] == "event: hello" and lines[-2:] == ["id: a1", "retry: 4"]
	assert json.loads(lines[1][6:]) == {"value": 5}
	assert (second, third, tail) == ("data: hi\ndata: there", ": done", "")


@check("routing")
def mixed_typed_and_explicit():
	from fastapi.sse import EventSourceResponse, ServerSentEvent
	app = FastAPI()

	@app.get("/events", response_class=EventSourceResponse)
	async def emit() -> AsyncIterator[Item]:
		yield {"value": "9", "extra": "drop-me"}
		yield ServerSentEvent(data=date(2024, 12, 31))
		yield ServerSentEvent(data="quoted")

	with TestClient(app) as client:
		parts = client.get("/events").text.strip().split("\n\n")
		assert [json.loads(p.removeprefix("data: ")) for p in parts] == [{"value": 9}, "2024-12-31", "quoted"]


@check("schema")
def schema_by_item_type():
	from fastapi.sse import EventSourceResponse, ServerSentEvent
	app = FastAPI()

	@app.get("/typed", response_class=EventSourceResponse)
	def typed() -> Iterator[Item]:
		yield Item(value=1)

	@app.get("/explicit", response_class=EventSourceResponse)
	def explicit() -> Iterator[ServerSentEvent]:
		yield ServerSentEvent(comment="OK")

	def schema(name):
		return app.openapi()["paths"]["/" + name]["get"]["responses"]["200"]["content"]["text/event-stream"]["itemSchema"]

	s = schema("typed")
	assert set(s["properties"]) >= {"data", "id", "event", "retry"}
	assert "data" in s["required"]
	field = s["properties"]["data"]
	assert field["contentMediaType"] == "application/json" and field["type"] == "string"
	assert "Item" in str(field["contentSchema"]) or "value" in str(field["contentSchema"])
	assert "data" not in schema("explicit").get("required", [])


@check("stream")
def first_event_before_completion_and_keepalive():
	from fastapi.sse import EventSourceResponse
	app = FastAPI()

	async def case():
		release, ended = asyncio.Event(), asyncio.Event()
		sent = []

		@app.get("/", response_class=EventSourceResponse)
		async def events():
			try:
				yield 7
				await release.wait()
			finally:
				ended.set()

		async def send(message):
			if message["type"] == "http.response.body" and message.get("body"):
				sent.append(message["body"])
				if b"ping" in message["body"]:
					release.set()

		async def receive():
			await asyncio.Event().wait()

		scope = dict(type="http", http_version="1.1", method="GET", scheme="http", path="/",
			query_string=b"", headers=[], server=("localhost", 80), client=("localhost", 10000))
		await asyncio.wait_for(app(scope, receive, send), timeout=19)
		assert b"data: 7\n\n" in sent[0] and b": ping\n\n" in b"".join(sent)
		assert ended.is_set()

	asyncio.run(case())


finish()
