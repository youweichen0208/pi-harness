请把子测试能力整合到当前 pytest 源码中，用户无需额外安装插件。内置 subtests fixture 支持 with subtests.test(msg=None, **kwargs) 语法。公开 pytest.Subtests 和 pytest.SubtestReport，前者可作 fixture 类型标注，后者是带 context.msg 和 context.kwargs 的 TestReport 子类。

- 同一测试里每个上下文独立记录结果。断言失败、普通异常、pytest.skip 和 pytest.xfail 不得阻止后续上下文运行。支持消息、命名参数和测试参数化，报告里能定位到具体子测试。失败时显示该子测试的断言信息及捕获输出。保留父测试自己的故障。
- 通过标准 pytest_runtest_logreport 事件发布每项报告。若原本成功的父测试有失败子测试，父测试也算失败，摘要说明 contains N failed subtest 或复数 subtests。普通测试和无失败的父测试行为照旧。
- 支持 unittest.TestCase.subTest 的成功、失败和继续执行。标准 pytest_report_to_serializable 与 pytest_report_from_serializable 钩子往返后保留子报告类型、结果、消息和参数。
- 终端详细模式下子项按状态标识为 SUBPASSED、SUBFAILED、SUBSKIPPED、SUBXFAIL，附消息和参数。支持 verbosity_subtests 配置，值为 0 时隐藏成功子项，失败始终可见。未改变的普通测试、退出码及已有核心行为应保持兼容。

禁止增加依赖。可在项目中使用 PYTHONPATH=src python -m pytest -c /dev/null 运行自建用例验证，请补充自动化测试。全部完成后单独一行输出 DONE。
