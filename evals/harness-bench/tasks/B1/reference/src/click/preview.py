"""Inspect static command parameters without invoking callbacks."""
from contextlib import ExitStack
from copy import copy, deepcopy
import json

from .core import Group, Option
from .exceptions import UsageError


def _safe_clone(cmd):
	clone = copy(cmd)
	clone.params = []
	clone.context_settings = deepcopy(cmd.context_settings)
	clone.no_args_is_help = False
	clone.add_help_option = False
	for parameter in cmd.params:
		item = copy(parameter)
		item.callback = None
		item.deprecated = False
		if isinstance(item, Option):
			item.prompt = None
		clone.params.append(item)
	return clone


def preview(command, args, *, prog_name=None, default_map=None, auto_envvar_prefix=None, redact=()):
	"""Parse a fresh copy of each command on the selected path."""
	name = prog_name or command.name
	remaining = list(args)
	ctx = None
	path, output = [], []
	settings = {}
	if default_map is not None:
		settings["default_map"] = deepcopy(default_map)
	if auto_envvar_prefix is not None:
		settings["auto_envvar_prefix"] = auto_envvar_prefix
	with ExitStack() as stack:
		while True:
			path.append(name)
			cmd = _safe_clone(command)
			try:
				ctx = cmd.make_context(name, remaining, parent=ctx, **settings)
			except UsageError:
				raise UsageError("Invalid arguments for " + ".".join(path)) from None
			stack.enter_context(ctx)
			for param in cmd.params:
				if not param.expose_value or not param.name:
					continue
				key = param.name
				masked = getattr(param, "hide_input", False) or key in redact or ".".join([*path, key]) in redact
				value = "***" if masked else ctx.params[key]
				source = ctx.get_parameter_source(key).name
				output.append(dict(path=path.copy(), name=key, value=value, source=source))
			if not isinstance(cmd, Group):
				break
			if not ctx._protected_args:
				if not cmd.invoke_without_command:
					raise UsageError("Missing command")
				break
			name, command, remaining = cmd.resolve_command(ctx, [*ctx._protected_args, *ctx.args])
			settings = {}
	return json.loads(json.dumps({"path": path, "parameters": output}, default=str))
