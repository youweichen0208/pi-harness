"""Black-box checks run only in a disposable, networkless scoring container."""
import json
import traceback

results = []

def check(group, regression=False):
	def run(fn):
		row = dict(group=group, name=fn.__name__, regression=regression, ok=False)
		try:
			fn()
			row["ok"] = True
		except BaseException:
			row["detail"] = traceback.format_exc(limit=3)[-800:]
		results.append(row)
		return fn
	return run

def finish():
	print(json.dumps(results, ensure_ascii=False))
