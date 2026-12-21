import copy
import json
import os
from unittest.mock import patch

import click
from click.testing import CliRunner
from judge import check, finish


def run(*args, **kwargs):
	from click.preview import preview
	result = preview(*args, **kwargs)
	assert json.loads(json.dumps(result)) == result
	assert set(result) == {"path", "parameters"}
	assert isinstance(result["parameters"], list)
	assert all(isinstance(p, dict) and set(p) == {"path", "name", "source", "value"} for p in result["parameters"])
	return result


@check("compatibility", True)
def ordinary_command():
	@click.command()
	@click.option("--port", type=int, default=14)
	def cli(port):
		click.echo(port)
	assert CliRunner().invoke(cli, []).output == "14\n"


@check("precedence")
def source_priority_and_type_conversion():
	@click.command()
	@click.option("-n", "--number", type=int, envvar="B1_TEST_N", default=11)
	def cli(number): pass
	for args, env, default_map, value, source in [(["-n", "33"], True, {"number": "13"}, 33, "COMMANDLINE"),
		([], True, {"number": "13"}, 21, "ENVIRONMENT"), ([], False, {"number": "13"}, 13, "DEFAULT_MAP"),
		([], False, None, 11, "DEFAULT")]:
		with patch.dict(os.environ, {"B1_TEST_N": "21"}):
			if not env:
				os.environ.pop("B1_TEST_N", None)
			assert run(cli, args, default_map=default_map) == {"path": ["cli"], "parameters": [
				{"name": "number", "value": value, "source": source, "path": ["cli"]}]}


@check("nesting")
def nested_aliases_maps_and_envvars():
	@click.group()
	@click.option("--mode", default="root")
	def app(mode): pass

	@app.group()
	def group(): pass

	@click.command()
	@click.option("--mode", default="local")
	@click.option("--workers", type=int, default=2)
	def deploy(**kwargs): pass
	group.add_command(deploy, "publish")
	defaults = {"group": {"publish": {"mode": "cluster"}}}
	before = copy.deepcopy(defaults)
	with patch.dict(os.environ, {"DEMO_GROUP_PUBLISH_WORKERS": "8"}):
		res = run(app, ("group", "publish"), prog_name="tool", default_map=defaults, auto_envvar_prefix="DEMO")
	path = ["tool", "group", "publish"]
	assert res["path"] == path and defaults == before
	assert res["parameters"] == [
		{"path": ["tool"], "name": "mode", "source": "DEFAULT", "value": "root"},
		{"path": path, "name": "mode", "source": "DEFAULT_MAP", "value": "cluster"},
		{"path": path, "name": "workers", "source": "ENVIRONMENT", "value": 8}]


@check("conversion")
def compound_values_and_context_settings():
	@click.command(context_settings={"default_map": {"color": "red"}})
	@click.option("--color", type=click.Choice(["red", "green"]), default="green")
	@click.option("-v", count=True)
	@click.option("--pair", multiple=True, type=int, nargs=2)
	@click.option("--no-cache/--cache", default=False)
	@click.option("--skip", is_flag=True, expose_value=False)
	@click.argument("files", nargs=-1)
	def cli(**kw): pass
	result = run(cli, ["-vv", "--pair", "1", "2", "--pair", "3", "4", "--no-cache", "--skip", "a", "b"])
	assert [p["name"] for p in result["parameters"]] == ["color", "v", "pair", "no_cache", "files"]
	assert [p["value"] for p in result["parameters"]] == ["red", 2, [[1, 2], [3, 4]], True, ["a", "b"]]
	assert result["parameters"][3]["value"] is True
	assert all(p["path"] == ["cli"] for p in result["parameters"])
	assert [p["source"] for p in result["parameters"]] == ["DEFAULT_MAP"] + ["COMMANDLINE"] * 4


@check("isolation")
def callback_input_and_output_isolation():
	calls = []
	def record(ctx, param, value):
		calls.append("param")
		return value.upper()
	@click.command()
	@click.option("--name", prompt=True, default="sam", callback=record)
	def cli(name): calls.append(name)
	args = []
	option = cli.params[0]
	with CliRunner().isolation("") as (out, err, _):
		result = run(cli, args)
		provided = ["--name", "dev"]
		assert run(cli, provided)["parameters"][0]["value"] == "dev"
		assert provided == ["--name", "dev"]
		assert not out.getvalue() and not err.getvalue()
	assert result["parameters"][0]["value"] == "sam"
	assert not calls and args == [] and cli.params[0] is option and option.callback is record and option.prompt
	assert click.get_current_context(silent=True) is None
	assert CliRunner().invoke(cli, ["--name", "dev"]).exit_code == 0
	assert calls == ["param", "DEV"]


@check("redaction")
def mask_and_redact_errors():
	@click.command()
	@click.option("--pin", type=int, hide_input=True)
	@click.option("--secret")
	@click.option("--key")
	def cli(**kw): pass
	args = ["--pin", "3091", "--secret", "proof-one", "--key", "proof-two"]
	res = run(cli, args, redact=["cli.secret", "key"])
	assert res == {"path": ["cli"], "parameters": [
		{"name": name, "path": ["cli"], "source": "COMMANDLINE", "value": "***"}
		for name in ("pin", "secret", "key")]}
	assert [p["value"] for p in run(cli, args)["parameters"]] == ["***", "proof-one", "proof-two"]
	try:
		run(cli, ["--pin", "leak-093"])
	except click.UsageError as e:
		assert "leak-093" not in str(e) + e.format_message()
	else:
		raise AssertionError("bad secret accepted")


@check("errors")
def invalid_paths_and_values():
	@click.group()
	def app(): pass

	@app.command()
	@click.option("--n", type=int, required=True)
	def child(n): pass
	for args in ([], ["missing"], ["child"], ["child", "--n", "2", "extra"], ["child", "--n", "2", "--bad"], ["child", "--n", "bad"]):
		before = args.copy()
		try:
			run(app, args)
		except click.UsageError:
			assert before == args
			assert click.get_current_context(silent=True) is None
			continue
		raise AssertionError("accepted invalid input")


finish()
