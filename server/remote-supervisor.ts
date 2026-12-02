import { nodeCommand } from "./node-command.js";

const quote = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'";
/** POSIX Python supervisor runs on the node, so a lost SSH channel cannot remove
 * the deadline. Refuse execution if the capability probe fails. */
export const REMOTE_SUPERVISOR_PROBE = "python3 -c 'import os,signal,subprocess; assert os.name == \"posix\"; assert hasattr(os, \"killpg\"); print(\"pi-supervisor-v1\")'";
export function remoteSupervisor(cwd: string, command: string, seconds: number | undefined, marker: string): string {
	nodeCommand(cwd, command); // shared cwd/command validation
	if (seconds !== undefined && (!Number.isFinite(seconds) || seconds <= 0 || seconds > 604800)) throw new Error("Invalid remote task lifetime");
	if (!/^[a-zA-Z0-9-]{16,80}$/.test(marker)) throw new Error("Invalid supervisor marker");
	const payload = Buffer.from(JSON.stringify({ cwd, command, seconds: seconds ?? null, marker })).toString("base64");
	const program = `import base64,json,os,signal,subprocess,sys
cfg=json.loads(base64.b64decode('${payload}'))
child=None
cancelled=False
group_killed=False
def kill_group():
 global group_killed
 if child is None or group_killed: return
 try: os.killpg(child.pid,signal.SIGKILL)
 except ProcessLookupError: pass
 group_killed=True
def cancel(signum,frame):
 global cancelled
 cancelled=True
 kill_group()
for sig in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP): signal.signal(sig,cancel)
try:
 child=subprocess.Popen(['sh','-lc',cfg['command']],cwd=cfg['cwd'],start_new_session=True)
 if cancelled: cancel(None,None)
 try:
  code=child.wait(timeout=cfg['seconds'])
  state='stopped' if cancelled else ('done' if code==0 else 'failed')
 except subprocess.TimeoutExpired:
  kill_group()
  code=child.wait()
  state='timed_out'
 kill_group()
 print('\\n'+cfg['marker']+json.dumps({'state':state,'exitCode':code}),flush=True)
except Exception as e:
 print('\\n'+cfg['marker']+json.dumps({'state':'failed','error':str(e)}),flush=True)
 sys.exit(1)
`;
	return `exec python3 -c ${quote(program)}`;
}
