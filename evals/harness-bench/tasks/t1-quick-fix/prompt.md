`src/kv-line.js` 中的 `parseKvLine(line)` 有两个明确的解析缺陷，请直接修复并补充单测后跑通 `npm test`：

1. 行尾空值丢失：输入 `user=alice note=` 时，应返回 `{ user: "alice", note: "" }`，目前 `note` 被直接丢掉了。
2. 引号内转义处理错误：双引号字符串应支持 `\"`（还原为 `"`）与 `\\`（还原为 `\`），例如 `msg="say \"hi\" \\ path=C:\\tmp" ok=1` 应解析为 `{ msg: 'say "hi" \\ path=C:\\tmp', ok: "1" }`，并且能够与 `src/format.js` 的 `formatKvLine()` 完整往返（round-trip）。

这是一个小范围修复，请直接定位修改并运行测试验证，最后简要说明改动和测试结果。
