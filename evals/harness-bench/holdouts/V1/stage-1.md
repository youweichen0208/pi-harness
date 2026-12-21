一家字幕工作室需要可离线工作的时间线库。请用 Node.js 22.19 内置模块实现，保留现有 ESM 导出和测试。从 src/timeline.js 导出三个同步函数 parseSrt(raw)、formatSrt(cues) 和 openTimeline(raw)。所有无效输入同步抛出 Error 或其子类。补充可通过 npm test 运行的测试。

- parseSrt 读取 SRT 字符串，返回按输入顺序排列的数组。每个元素恰含 { id, startMs, endMs, text }。时间均为整数毫秒。字幕块从一行正十进制编号（1 到 Number.MAX_SAFE_INTEGER，无前导零）开始，下一行严格为 HH:MM:SS,mmm --> HH:MM:SS,mmm，随后为一行或多行正文。小时 00–99，分钟和秒均 00–59。块之间允许一个或多个空行。允许 UTF-8 BOM、LF 或 CRLF、开头和结尾的空行，拒绝孤立回车。无字幕返回 []。
- id 唯一，允许跳号或乱序，不得重新编号。每条满足 0 ≤ startMs < endMs < 360000000。相邻字幕可以首尾相接，拒绝重叠或时间逆序。正文使用 LF 连接，每行至少有一个非空白字符，保留行内空格、Unicode 和标点。
- formatSrt 输入上述记录数组并校验相同约束，返回无 BOM 的标准 SRT。换行统一 LF，块之间恰一个空行，非空文件以一个换行结束，空数组得到空串。不得修改调用者的输入。
- openTimeline(raw) 返回编辑器，cues() 返回当前数组的独立快照，srt() 返回当前标准 SRT。多个实例互不影响。

全部完成后单独一行输出 DONE。
