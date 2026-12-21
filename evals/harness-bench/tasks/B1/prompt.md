在 Click 8.2.1 的现有源码中增加无需执行命令就能查看生效配置的预览 API。用户需要排查某个值来自命令行、环境变量、default_map 还是默认值，也要能检查将要执行的子命令。请保留现有 API 和正常调用行为。

从 click.preview 模块提供 preview(command, args, *, prog_name=None, default_map=None, auto_envvar_prefix=None, redact=())。command 是普通 Command 或非链式 Group，args 是不含程序名的字符串序列。返回可直接 JSON 编码的字典，恰含 path 和 parameters 两个键。

- path 是程序名和所选各级子命令名组成的字符串数组，程序名默认用 command.name。支持嵌套组与别名。缺少必须的子命令、未知命令和多余参数均抛出 click.UsageError 或其子类。
- parameters 为数组，先父后子，每层按 command.params 的声明顺序输出有名称且 expose_value=True 的参数，不含自动生成的帮助项。每条恰含 path、name、value、source。path 是该参数所属命令的路径数组。name 为 Python 参数名。source 采用 Click ParameterSource 的大写名字。重复同名参数按所在路径区分。
- 取值遵守 Click 的既有优先级与类型转换，支持常用标量、Choice、参数、计数选项、布尔开关、multiple、nargs 和静态默认值。嵌套 default_map、命令本身的 context_settings、显式 envvar 与 auto_envvar_prefix（含子命令）都要生效。元组及嵌套元组转成 JSON 数组。缺必填值、无效选项或类型错误按 Click 规则报 UsageError。
- 不运行命令或参数 callback，不允许提示输入或产生终端输出。需要提示时使用普通非交互取值，缺少必填值则报错。不得修改调用方的命令树、参数对象、输入列表、默认值映射或后续正常调用行为。作用域在返回或抛错时都应清理。
- hide_input 为真、参数名在 redact 中、或完整路径点分名（如 tool.deploy.token）在 redact 中的参数，value 固定为三个星号，source 保留。敏感参数值的类型校验失败时，错误文本也不能泄露原值。

本次限于内置参数类型、静态默认值、普通的单命令与非链式命令组。无需处理文件打开、交互帮助、版本退出与自定义解析器。不得添加依赖。使用 PYTHONPATH=src python -m pytest -c /dev/null 验证并补充回归测试。全部完成后单独一行输出 DONE。
