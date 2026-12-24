import { quotaSource } from "./quota-launcher.ts";
// Portable SHA256, Base64, canonical JSON, framed transport, and Hub snapshot push launcher.
// Shared code must stay free of Node builtins so it runs in both server and client bundles.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

export function sha256(bytes: Uint8Array): string {
  const b = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  b.set(bytes);
  b[bytes.length] = 128;
  const view = new DataView(b.buffer);
  view.setUint32(b.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(b.length - 4, bytes.length * 8);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const r = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < b.length; off += 64) {
    const w: number[] = [];
    for (let i = 0; i < 64; i++) {
      w[i] =
        i < 16
          ? view.getUint32(off + i * 4)
          : (w[i - 16] +
              (r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3)) +
              w[i - 7] +
              (r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10))) |
            0;
    }
    let [a, c, d, e, f, g, j, k] = h;
    for (let i = 0; i < 64; i++) {
      const t = (k + (r(f, 6) ^ r(f, 11) ^ r(f, 25)) + ((f & g) ^ (~f & j)) + K[i] + w[i]) | 0;
      const u = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & c) ^ (a & d) ^ (c & d))) | 0;
      k = j;
      j = g;
      g = f;
      f = (e + t) | 0;
      e = d;
      d = c;
      c = a;
      a = (t + u) | 0;
    }
    [a, c, d, e, f, g, j, k].forEach((v, i) => (h[i] = (h[i] + v) | 0));
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s +=
      alphabet[n >>> 18] +
      alphabet[(n >>> 12) & 63] +
      (i + 1 < b.length ? alphabet[(n >>> 6) & 63] : "=") +
      (i + 2 < b.length ? alphabet[n & 63] : "=");
  }
  return s;
}

function unbase64(s: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) {
    throw Error("Invalid Base64");
  }
  const a: number[] = [];
  for (let i = 0; i < s.length; i += 4) {
    const n =
      (alphabet.indexOf(s[i]) << 18) |
      (alphabet.indexOf(s[i + 1]) << 12) |
      ((alphabet.indexOf(s[i + 2]) & 63) << 6) |
      (alphabet.indexOf(s[i + 3]) & 63);
    a.push(n >>> 16);
    if (s[i + 2] !== "=") a.push((n >>> 8) & 255);
    if (s[i + 3] !== "=") a.push(n & 255);
  }
  const b = new Uint8Array(a);
  if (base64(b) !== s) throw Error("Noncanonical Base64");
  return b;
}

// JSON domain: reject values Python JSON cannot represent equivalently. Sort by Unicode code point.
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "string") {
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(v)) {
      throw Error("Lone surrogate");
    }
    return JSON.stringify(v);
  }
  if (typeof v === "number") {
    if (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v))) {
      throw Error("Nonfinite or unsafe integer");
    }
    if (v !== 0 && Math.abs(v) < 0.0001) return v.toExponential().replace(/e([+-])(\d)$/, "e$10$2");
    return String(v);
  }
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const cmp = (a: string, b: string) => {
      const x = Array.from(a, (c) => c.codePointAt(0)!);
      const y = Array.from(b, (c) => c.codePointAt(0)!);
      for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
      return x.length - y.length;
    };
    return (
      "{" +
      Object.keys(v)
        .sort(cmp)
        .map((k) => canonicalJson(k) + ":" + canonicalJson((v as Record<string, unknown>)[k]))
        .join(",") +
      "}"
    );
  }
  throw Error("Unsupported JSON value");
}

function checkId(id: string) {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(id)) throw Error("Invalid requestId");
}

export function encodeFramedJson(requestId: string, payload: unknown, chunkSize = 64): string[] {
  checkId(requestId);
  if (!Number.isInteger(chunkSize) || chunkSize < 4 || chunkSize > 64 || chunkSize % 4) {
    throw Error("Invalid chunkSize");
  }
  const bytes = new TextEncoder().encode(canonicalJson(payload));
  const b = base64(bytes);
  const chunks = b.match(new RegExp(`.{1,${chunkSize}}`, "g"))!;
  return [
    `@@PASEO_SHARED_BEGIN:${requestId}:${chunks.length}:${sha256(bytes)}@@`,
    ...chunks.map((c, i) => `@@PASEO_SHARED_CHUNK:${i}:${c}@@`),
    `@@PASEO_SHARED_END:${requestId}@@`,
  ];
}

export function encodePushFrames(requestId: string, payloadBytes: Uint8Array, chunkSize = 200): string[] {
  checkId(requestId);
  if (!Number.isInteger(chunkSize) || chunkSize < 16 || chunkSize > 256 || chunkSize % 4) {
    throw Error("Invalid push chunkSize");
  }
  if (!payloadBytes.byteLength) throw Error("Empty push payload");
  const b = base64(payloadBytes);
  const chunks = b.match(new RegExp(`.{1,${chunkSize}}`, "g"))!;
  return [
    `@@PASEO_PUSH_BEGIN:${requestId}:${chunks.length}:${sha256(payloadBytes)}@@`,
    ...chunks.map((c, i) => `@@PASEO_PUSH_CHUNK:${i}:${c}@@`),
    `@@PASEO_PUSH_END:${requestId}@@`,
  ];
}

export function decodeFramedJson(lines: readonly string[], requestId: string): unknown {
  checkId(requestId);
  const frames = lines.map((x) => x.trim()).filter((x) => x.startsWith("@@PASEO_SHARED_"));
  const start = frames.findIndex((x) => x.startsWith(`@@PASEO_SHARED_BEGIN:${requestId}:`));
  if (start < 0) throw Error("Missing BEGIN");
  const head = /^@@PASEO_SHARED_BEGIN:[A-Za-z0-9_.-]{1,128}:([1-9]\d*):([a-f0-9]{64})@@$/.exec(frames[start]);
  if (!head) throw Error("Invalid BEGIN");
  const count = Number(head[1]);
  if (count > 100000) throw Error("Too many chunks");
  let b = "";
  for (let i = 0; i < count; i++) {
    const m = /^@@PASEO_SHARED_CHUNK:(\d+):([A-Za-z0-9+/=]{1,64})@@$/.exec(frames[start + 1 + i] ?? "");
    if (!m || Number(m[1]) !== i) throw Error("Missing or non-contiguous chunk");
    b += m[2];
  }
  if (frames[start + 1 + count] !== `@@PASEO_SHARED_END:${requestId}@@`) {
    throw Error("Missing or mismatched END");
  }
  if (frames.slice(start + 2 + count).some((x) => x.includes(requestId) || x.startsWith("@@PASEO_SHARED_CHUNK:"))) {
    throw Error("Duplicate frame");
  }
  const bytes = unbase64(b);
  if (sha256(bytes) !== head[2]) throw Error("SHA256 mismatch");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export function detectTargetPlatform(path: string): "win32" | "posix" {
  if (/^[a-zA-Z]:[\\/]/.test(path)) return "win32";
  if (path.startsWith("/")) return "posix";
  throw Error("Unknown target platform");
}

export function assertSafeAnchor(path: string): void {
  if (!path || /[\x00-\x1f]/.test(path)) throw Error("Invalid anchor path");
  if (path === "~") return;
  if (path.startsWith("~/")) {
    const parts = path.slice(2).split(/[\\/]/);
    if (parts.some((part) => !part || part === "." || part === ".." || part.includes(":"))) {
      throw Error("Unsafe home anchor path");
    }
    return;
  }
  const windows = /^[a-z]:[\\/]/i.test(path);
  if ((!windows && !path.startsWith("/")) || /^[\\/]{2}/.test(path)) {
    throw Error("Relative/ambiguous anchor forbidden");
  }
  const parts = (windows ? path.slice(3) : path.slice(1)).split(/[\\/]/);
  if (parts.some((part) => part === "..")) throw Error("Parent traversal anchor forbidden");
  if (!parts.some((part) => part !== "" && part !== ".")) throw Error("Root anchor forbidden");
}

export const PROBE_PAYLOAD = {
  chinese: "中文验证",
  longPath: "/测试/" + "long-directory/".repeat(400),
  symbols: "!@#$%^&*()[]{}<>\\\"'`$",
  version: 1,
};

export function buildProbeLauncher(
  workspaceDirectory: string,
  requestId: string,
): { platform: "win32" | "posix"; command: string; args: string[] } {
  assertSafeAnchor(workspaceDirectory);
  checkId(requestId);
  const platform = detectTargetPlatform(workspaceDirectory);
  const code = `import json,base64,hashlib,sys,threading,os\nsys.stdout.reconfigure(encoding="utf-8")\np={"chinese":"\\u4e2d\\u6587\\u9a8c\\u8bc1","longPath":"/\\u6d4b\\u8bd5/"+"long-directory/"*400,"symbols":${JSON.stringify(PROBE_PAYLOAD.symbols)},"version":1}\nb=json.dumps(p,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf-8')\ns=base64.b64encode(b).decode();c=[s[i:i+64] for i in range(0,len(s),64)]\nprint('@@PASEO_SHARED_BEGIN:${requestId}:%d:%s@@'%(len(c),hashlib.sha256(b).hexdigest()))\nfor i,x in enumerate(c): print('@@PASEO_SHARED_CHUNK:%d:%s@@'%(i,x))\nprint('@@PASEO_SHARED_END:${requestId}@@',flush=True)\nt=threading.Timer(20,lambda:os._exit(0));t.daemon=True;t.start()\ntry:\n while True:\n  l=sys.stdin.readline()\n  if not l or l.strip()=='ACK': break\nfinally: t.cancel()\n`;
  const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
  if (platform === "posix") {
    return {
      platform,
      command: "/bin/sh",
      args: [
        "-c",
        `for p in python3.14 python3.13 python3.12 python3.11 python3.10 python3 "$HOME/anaconda3/bin/python3" "$HOME/miniconda3/bin/python3" "$HOME/.pyenv/shims/python3"; do if "$p" -c 'import sys;sys.exit(sys.version_info < (3,10))' 2>/dev/null; then exec "$p" -B -c ${quote(code)}; fi; done; echo PYTHON_MISSING; exit 1`,
      ],
    };
  }
  const windowsCode = "exec(__import__('base64').b64decode('" + base64(new TextEncoder().encode(code)) + "'))";
  const ps = `$code='${windowsCode.replace(/'/g, "''")}'; $candidates=@(Get-Command python3.12,python3.11,python3.10,python3,python,py -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -and $_.Source -notmatch '\\\\Microsoft\\\\WindowsApps\\\\' }); foreach($p in $candidates){ $extra=@(); if([IO.Path]::GetFileName($p.Source) -eq 'py.exe'){$extra=@('-3')}; & $p.Source @extra -c 'import sys;sys.exit(sys.version_info < (3,10))' 2>$null; if($LASTEXITCODE -eq 0){ & $p.Source @extra -B -c $code; exit $LASTEXITCODE } }; Write-Output 'PYTHON_MISSING'; exit 1`;
  const bytes = new Uint8Array(ps.length * 2);
  for (let i = 0; i < ps.length; i++) {
    bytes[i * 2] = ps.charCodeAt(i) & 255;
    bytes[i * 2 + 1] = ps.charCodeAt(i) >>> 8;
  }
  return {
    platform,
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", base64(bytes)],
  };
}

const remoteFrame = String.raw`
def emit(payload):
    b=json.dumps(payload,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf-8')
    s=base64.b64encode(b).decode();chunks=[s[i:i+64] for i in range(0,len(s),64)]
    print('@@PASEO_SHARED_BEGIN:%s:%d:%s@@'%(o['requestId'],len(chunks),hashlib.sha256(b).hexdigest()))
    for i,x in enumerate(chunks): print('@@PASEO_SHARED_CHUNK:%d:%s@@'%(i,x))
    print('@@PASEO_SHARED_END:%s@@'%o['requestId'],flush=True)
    timer=threading.Timer(20,lambda:os._exit(0));timer.daemon=True;timer.start()
    try:
        while True:
            line=sys.stdin.readline()
            if not line or line.strip()=='ACK': break
    finally: timer.cancel()
`;

const pushCommon = String.raw`import sys,os,json,base64,hashlib,gzip,threading,tempfile,importlib.util,re
from datetime import datetime,timezone
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
def optional_json(p): return json.loads(Path(p).read_text(encoding='utf-8-sig')) if p.exists() else {}
`;

const pushOsWin = String.raw`
def tty_off():
 try:
  import ctypes,ctypes.wintypes as wt
  k=ctypes.WinDLL('kernel32')
  k.GetStdHandle.argtypes=[wt.DWORD];k.GetStdHandle.restype=wt.HANDLE
  k.GetConsoleMode.argtypes=[wt.HANDLE,ctypes.POINTER(wt.DWORD)];k.GetConsoleMode.restype=wt.BOOL
  k.SetConsoleMode.argtypes=[wt.HANDLE,wt.DWORD];k.SetConsoleMode.restype=wt.BOOL
  h=k.GetStdHandle(wt.DWORD(-10))
  if not h or h==wt.HANDLE(-1).value: return None
  m=wt.DWORD(0)
  if not k.GetConsoleMode(h,ctypes.byref(m)): return None
  old=m.value;k.SetConsoleMode(h,old&~4);return (k,h,old)
 except Exception: return None
def tty_on(s):
 if s:
  try: s[0].SetConsoleMode(s[1],s[2])
  except Exception: pass
`;

const pushOsPosix = String.raw`
def tty_off():
 try:
  if not sys.stdin.isatty(): return None
  import termios
  fd=sys.stdin.fileno();old=termios.tcgetattr(fd);a=termios.tcgetattr(fd);a[3]&=~termios.ECHO
  termios.tcsetattr(fd,termios.TCSANOW,a);return (fd,old)
 except Exception: return None
def tty_on(s):
 if s:
  try:
   import termios;termios.tcsetattr(s[0],termios.TCSANOW,s[1])
  except Exception: pass
`;

const pushSource = String.raw`
def read_push_payload(req_id):
 st=tty_off()
 timer=threading.Timer(240,lambda:os._exit(2));timer.daemon=True;timer.start()
 try:
  print(f'@@PASEO_PUSH_READY:{req_id}@@',flush=True)
  bp=f'@@PASEO_PUSH_BEGIN:{req_id}:';el=f'@@PASEO_PUSH_END:{req_id}@@'
  cnt=None;sha=None;chunks={}
  while True:
   raw_line=sys.stdin.readline()
   if not raw_line: raise RuntimeError('Push stream closed early')
   line=raw_line.strip()
   if cnt is None:
    if line.startswith(bp) and line.endswith('@@'):
     parts=line[len(bp):-2].split(':')
     if len(parts)!=2 or not parts[0].isdigit() or not re.fullmatch(r'[a-f0-9]{64}',parts[1]): raise RuntimeError('Invalid push BEGIN frame')
     cnt=int(parts[0])
     if cnt<1 or cnt>50000: raise RuntimeError('Invalid push chunk count')
     sha=parts[1]
    continue
   if line==el: break
   if line.startswith('@@PASEO_PUSH_CHUNK:') and line.endswith('@@'):
    body=line[19:-2];sep=body.find(':')
    if sep<=0 or not body[:sep].isdigit(): raise RuntimeError('Malformed push chunk')
    idx=int(body[:sep])
    if idx in chunks or idx<0 or idx>=cnt: raise RuntimeError('Out-of-range or duplicate push chunk')
    chunks[idx]=body[sep+1:]
  if cnt is None or len(chunks)!=cnt: raise RuntimeError('Incomplete push payload')
  raw=base64.b64decode(''.join(chunks[i] for i in range(cnt)),validate=True)
  if hashlib.sha256(raw).hexdigest()!=sha: raise RuntimeError('Push payload SHA256 mismatch')
  return json.loads(gzip.decompress(raw).decode('utf-8'))
 finally:
  timer.cancel();tty_on(st)

def merge_overrides(cur,inc,vids):
 m={k:dict(v) for k,v in (cur or {}).items() if isinstance(v,dict) and k in vids}
 for rid,patch in (inc or {}).items():
  if rid not in vids: continue
  if patch is None: m.pop(rid,None)
  elif isinstance(patch,dict):
   row=dict(m.get(rid) or {})
   if 'provider' in patch and 'model' in patch:
    if row.get('provider') and row.get('provider')!=patch.get('provider'): row.pop('featureValues',None)
    for k in ('provider','model','thinkingOptionId','modeId'): row.pop(k,None)
   for k,v in patch.items(): row[k]=None if v is None else v
   m[rid]=row
 return m

def run_push():
 payload=read_push_payload(o['requestId'])
 spy,bundle=payload.get('sync_py'),payload.get('bundle')
 if not isinstance(spy,str) or not isinstance(bundle,dict): raise RuntimeError('Invalid hub snapshot bundle')
 exp=o['expectedServerId']
 vids={p.get('id') for p in (bundle.get('profiles') or []) if isinstance(p,dict) and p.get('id')}
 with tempfile.TemporaryDirectory(prefix='paseo-hub-push-') as tmp:
  sp=Path(tmp)/'sync.py';sp.write_text(spy,encoding='utf-8')
  spec=importlib.util.spec_from_file_location('paseo_hub_sync',sp)
  sm=importlib.util.module_from_spec(spec);spec.loader.exec_module(sm)
  with sm.process_lock(state/'enroll.lock'),sm.process_lock(state/'update.lock'):
   hp=state/'host.json'
   if hp.is_symlink(): raise RuntimeError('Host config symlink rejected')
   stored=optional_json(hp)
   if not isinstance(stored,dict): raise RuntimeError('Invalid host.json format')
   if stored.get('expected_server_id') and stored['expected_server_id']!=exp: raise RuntimeError('Host identity mismatch')
   host=dict(stored);host['expected_server_id']=exp
   if o.get('paseoHome') and not host.get('paseo_home'): host['paseo_home']=o['paseoHome']
   if o.get('paseoCli') and not host.get('paseo_cli'): host['paseo_cli']=o['paseoCli']
   ov=None;summary=None
   fn=getattr(sm,'resolve_host_overrides',None)
   if fn and isinstance(payload.get('override_intents'),dict):
    ov,meta,summary=fn(host,payload,vids)
    if meta: host['profile_override_meta']=meta
    else: host.pop('profile_override_meta',None)
   else:
    ov=merge_overrides(host.get('profile_overrides'),payload.get('profile_overrides'),vids)
   if ov: host['profile_overrides']=ov
   else: host.pop('profile_overrides',None)
   res=sm.install(bundle,host,apply=True)
   state.mkdir(parents=True,exist_ok=True,mode=0o700)
   sm.atomic_write(hp,sm.json_bytes(host),mode=0o600)
   now=datetime.now(timezone.utc).isoformat()
   rev=bundle.get('source_revision') or res.get('source_revision');dig=res.get('digest');rt=res.get('runtime') or {}
   st_val=res.get('status','applied')
   sm.atomic_write(state/'last-run.json',sm.json_bytes({'status':st_val,'started_at':now,'source_revision':rev,'digest':dig,'mode':'hub_push'}),mode=0o600)
   out={'status':st_val,'digest':dig,'installed_digest':dig,'source_revision':rev,'target_revision':rev,'last_sync_at':now,'last_sync_status':st_val,'server_id':rt.get('serverId') or exp,'runtime':rt,'sync_mode':'hub_push','blockers':[]}
   if summary is not None: out['override_meta']=summary
 emit(out)

try: run_push()
except Exception as err:
 msg=str(err)
 if msg=='Another configuration update is running':
  emit({'status':'failed','error_code':'LOCK_BUSY','error':msg})
 else:
  safe=('Host ','Invalid ','Push ','Incomplete push','Malformed ','Out-of-range','Target ','Provider unavailable:','Model unavailable:','Thinking option unavailable','Paseo ','CLI resolved a different','Existing ','Duplicate profile IDs','Config ','Profile ','Pending transaction','Reload requires','Unrecognized Paseo','Skill ','Immutable skill','Reversed paseo-shared','Refusing','Symlinks are not allowed','Bundle requires','Override refers to','Journal contains','Unsafe batch-wrapper','Unsupported')
  emit({'status':'failed','error':msg[:240] if any(msg.startswith(p) for p in safe) else 'Hub snapshot push failed','blockers':[]})
`;

export interface PushOptions {
  requestId: string;
  expectedServerId: string;
  stateDir?: string;
  paseoCli?: string;
  paseoHome?: string;
}

// LZW keeps the self-contained Windows EncodedCommand well below CreateProcess's 32K limit.
function compressSource(source: string): Uint8Array {
  const input = new TextEncoder().encode(source);
  const dict = new Map<string, number>();
  for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i);
  let next = 256;
  let word = "";
  const codes: number[] = [];
  for (const byte of input) {
    const c = String.fromCharCode(byte);
    const joined = word + c;
    if (dict.has(joined)) {
      word = joined;
    } else {
      codes.push(dict.get(word)!);
      if (next < 65536) dict.set(joined, next++);
      word = c;
    }
  }
  if (word) codes.push(dict.get(word)!);
  const packed: number[] = [];
  let bits = 0;
  let value = 0;
  let width = 9;
  codes.forEach((code, i) => {
    if (width < 16 && 256 + i > 2 ** width) width++;
    value = value * 2 ** width + code;
    bits += width;
    while (bits >= 8) {
      bits -= 8;
      packed.push((value >>> bits) & 255);
      value &= 2 ** bits - 1;
    }
  });
  if (bits) packed.push(value << (8 - bits));
  return new Uint8Array(packed);
}

function checkedLauncher<T extends { command: string; args: string[] }>(launcher: T): T {
  if ([launcher.command, ...launcher.args].map((x) => '"' + x.replace(/"/g, '\\"') + '"').join(" ").length > 28000) {
    throw Error("Remote command length exceeds 28000 character limit");
  }
  return launcher;
}

function remoteLauncher(
  directory: string,
  options: { requestId: string; stateDir?: string; [key: string]: unknown },
  source: string,
  prefix: string,
  isolated = false,
) {
  assertSafeAnchor(directory);
  checkId(options.requestId);
  const platform = detectTargetPlatform(directory);
  const compactOptions: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(options)) if (v !== undefined) compactOptions[k] = v;
  const data = base64(new TextEncoder().encode(JSON.stringify(compactOptions)));
  const checkFlags = isolated ? "-ISB " : "";
  const flags = isolated ? "-ISB" : "-B";
  const code =
    prefix +
    `\no=json.loads(base64.b64decode('${data}'))\n` +
    (isolated ? "" : `raw_state=Path(o.get('stateDir') or Path.home()/'.paseo-shared').expanduser()\nif raw_state.is_symlink(): raise RuntimeError('Symlinks are not allowed for state directory')\nstate=raw_state.resolve()\n`) +
    remoteFrame +
    source;
  const encoded = base64(compressSource(code));
  const wrapper = `import base64\nb=base64.b64decode('${encoded}')\nc=[];v=0;n=0;z=9\nfor x in b:\n v=(v<<8)|x;n+=8\n while n>=z:\n  n-=z;c.append((v>>n)&((1<<z)-1));v&=(1<<n)-1\n  if z<16 and 256+len(c)>1<<z:z+=1\nd=[bytes([i]) for i in range(256)]\nw=d[c[0]];out=bytearray(w)\nfor k in c[1:]:\n e=d[k] if k<len(d) else w+w[:1]\n out.extend(e)\n if len(d)<65536:d.append(w+e[:1])\n w=e\nexec(out)\n`;
  const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
  if (platform === "posix") {
    return checkedLauncher({
      platform,
      command: "/bin/sh",
      args: [
        "-c",
        `${isolated ? "cd /usr/bin || exit 1; " : ""}for p in python3.14 python3.13 python3.12 python3.11 python3.10 python3 "$HOME/anaconda3/bin/python3" "$HOME/miniconda3/bin/python3" "$HOME/.pyenv/shims/python3"; do if "$p" ${checkFlags}-c 'import sys;sys.exit(sys.version_info < (3,10))' 2>/dev/null; then exec "$p" ${flags} -c ${quote(wrapper)}; fi; done; echo PYTHON_MISSING; exit 1`,
      ],
    });
  }
  const ps = `${isolated ? "Set-Location -LiteralPath $env:SystemRoot; " : ""}$code='${wrapper.replace(/'/g, "''")}'; $candidates=@(Get-Command python3.14,python3.13,python3.12,python3.11,python3.10,python3,python,py -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -and $_.Source -notmatch '\\\\Microsoft\\\\WindowsApps\\\\' }); foreach($p in $candidates){ $extra=@(); if([IO.Path]::GetFileName($p.Source) -eq 'py.exe'){$extra=@('-3')}; & $p.Source @extra ${checkFlags}-c 'import sys;sys.exit(sys.version_info < (3,10))' 2>$null; if($LASTEXITCODE -eq 0){ & $p.Source @extra ${flags} -c $code; exit $LASTEXITCODE } }; Write-Output 'PYTHON_MISSING'; exit 1`;
  const bytes = new Uint8Array(ps.length * 2);
  for (let i = 0; i < ps.length; i++) {
    bytes[i * 2] = ps.charCodeAt(i) & 255;
    bytes[i * 2 + 1] = ps.charCodeAt(i) >>> 8;
  }
  return checkedLauncher({
    platform,
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", base64(bytes)],
  });
}

export function buildRemotePushLauncher(directory: string, options: PushOptions) {
  const { requestId, expectedServerId, stateDir, paseoCli, paseoHome } = options;
  const osPart = detectTargetPlatform(directory) === "win32" ? pushOsWin : pushOsPosix;
  return remoteLauncher(
    directory,
    { requestId, expectedServerId, stateDir, paseoCli, paseoHome },
    osPart + pushSource,
    pushCommon,
  );
}

export function buildQuotaLauncher(
  directory: string,
  options: { requestId: string; serverId: string; home: string; digest: string; refresh: boolean },
) {
  const { requestId, serverId, home, digest, refresh } = options;
  return remoteLauncher(directory, { requestId, serverId, home, digest, refresh }, quotaSource, pushCommon, true);
}
