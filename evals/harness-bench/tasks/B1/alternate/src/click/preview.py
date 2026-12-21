"""Preview parsed parameter sources one command at a time."""
import copy
import json

from .core import Group, Option
from .exceptions import UsageError


def preview(command, args, *, prog_name=None, default_map=None, auto_envvar_prefix=None, redact=()):
	items = []
	restricted = set(redact)

	def walk(cmd, tokens, parent, names):
		settings = dict(cmd.context_settings)
		if parent is None:
			if auto_envvar_prefix is not None:
				settings.update(auto_envvar_prefix=auto_envvar_prefix)
			if default_map is not None:
				settings.update(default_map=copy.deepcopy(default_map))
		# A copy avoids filling the original command's lazy help option cache.
		parser_owner = copy.copy(cmd)
		parser_owner.add_help_option = False
		with cmd.context_class(parser_owner, info_name=names[-1], parent=parent, **settings) as ctx:
			opts, rest, _ = parser_owner.make_parser(ctx).parse_args(args=list(tokens))
			for original in cmd.params:
				p = copy.copy(original)
				if isinstance(p, Option):
					p.prompt = None
				p.callback = None
				raw, source = p.consume_value(ctx, opts)
				hidden = getattr(p, "hide_input", False) or p.name in restricted or ".".join(names + [p.name or ""]) in restricted
				try:
					value = p.process_value(ctx, raw)
				except UsageError:
					if hidden:
						raise UsageError("Invalid protected argument") from None
					raise
				if not p.name or not p.expose_value:
					continue
				ctx.params[p.name] = value
				items.append({"name": p.name, "source": source.name, "path": names,
					"value": "***" if hidden else json.loads(json.dumps(value, default=str))})
			if isinstance(cmd, Group):
				if rest:
					child_name, selected, tail = cmd.resolve_command(ctx, rest)
					return walk(selected, tail, ctx, names + [child_name])
				if not cmd.invoke_without_command:
					ctx.fail("A child command is required")
			elif rest and not ctx.allow_extra_args:
				ctx.fail("Unexpected arguments")
			return names

	path = walk(command, args, None, [prog_name or command.name])
	return {"parameters": items, "path": path}
