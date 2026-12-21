import subprocess
import tempfile
import sys
import textwrap
from pathlib import Path
from judge import check, finish


def run(test, *args, conftest=""):
	with tempfile.TemporaryDirectory() as d:
		Path(d, "test_cases.py").write_text(textwrap.dedent(test))
		Path(d, "conftest.py").write_text(textwrap.dedent(conftest))
		cmd = [sys.executable, "-m", "pytest", "-v", "--tb=short", "--color=no", "--disable-warnings", *args]
		r = subprocess.run(cmd, cwd=d, capture_output=True, timeout=9, text=True)
		return r.returncode, r.stdout + r.stderr


@check("regression", True)
def ordinary_cases():
	code, log = run("""
		import pytest
		def test_ok(): assert True
		@pytest.mark.skip
		def test_skip(): pass
	""")
	assert code == 0 and "1 passed" in log and "1 skipped" in log, log[-400:]


@check("execution")
def multiple_failing_contexts_continue():
	code, log = run("""
		def test_main(subtests):
			with subtests.test("A", number=3):
				print("diagnostic-007")
				assert 1 == 2
			with subtests.test("B"):
				raise ValueError("other")
			with subtests.test("C"):
				assert True
	""")
	assert code == 1 and "contains 2 failed subtests" in log, log[-500:]
	assert all(text in log for text in ("SUBFAILED", "number=3", "SUBPASSED", "diagnostic-007", "ValueError: other")), log[-500:]


@check("execution")
def parameterized_top_level_failure():
	code, log = run("""
		import pytest
		@pytest.mark.parametrize("i", [1, 2])
		def test_main(i, subtests):
			with subtests.test("nested", key=i):
				assert i == 2
			if i == 1:
				pytest.fail("outer failure marker")
	""")
	assert code == 1 and "SUBFAILED" in log and "outer failure marker" in log and "1 passed" in log, log[-450:]


@check("status")
def selective_verbosity():
	source = """
		def test_mix(subtests):
			with subtests.test("a"):
				assert True
			with subtests.test("b"):
				assert False
	"""
	code, log = run(source, "-o", "verbosity_subtests=0")
	assert code == 1 and "SUBFAILED" in log and "SUBPASSED" not in log, log[-450:]
	assert "contains 1 failed subtest" in log, log[-450:]


@check("status")
def skip_and_xfail():
	code, log = run("""
		import pytest
		def test_ok(subtests):
			with subtests.test("a"):
				pytest.skip("reason")
			with subtests.test("b"):
				pytest.xfail("pending")
			with subtests.test("c"):
				assert True
	""")
	assert code == 0 and all(t in log for t in ("SUBPASSED", "SUBSKIPPED", "SUBXFAIL")), log[-600:]


@check("unittest")
def subtest_interop():
	code, log = run("""
		import unittest
		class T(unittest.TestCase):
			def test_inner(self):
				for n in (1, 2):
					with self.subTest("unit", i=n):
						self.assertEqual(n, 2)
	""", "-s", conftest="""
		import pytest
		def pytest_runtest_logreport(report):
			if isinstance(report, pytest.SubtestReport):
				print("observed", report.outcome, report.context.kwargs["i"])
	""")
	assert code == 1 and all(t in log for t in ("SUBFAILED", "observed failed 1", "observed passed 2")), log[-450:]


@check("hooks")
def public_report_roundtrip():
	code, log = run("""
		import pytest
		def test_api(subtests: pytest.Subtests):
			assert isinstance(subtests, pytest.Subtests)
			with subtests.test("note", tag=9):
				pass
	""", "-s", conftest="""
		import json
		import pytest
		def pytest_configure(config):
			global hooks
			hooks = config.hook
		def pytest_runtest_logreport(report):
			if isinstance(report, pytest.SubtestReport):
				wire = hooks.pytest_report_to_serializable(config=None, report=report)
				result = hooks.pytest_report_from_serializable(config=None, data=json.loads(json.dumps(wire)))
				assert type(result) is type(report) and result.passed
				assert result.context.msg == "note" and result.context.kwargs == {"tag": 9}
				print("roundtrip_ok")
	""")
	assert code == 0 and "roundtrip_ok" in log, log[-550:]


finish()
