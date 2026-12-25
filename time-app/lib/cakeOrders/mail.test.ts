// The mailbox reader (lib/cakeOrders/mail.ts) against a fake IMAP server on
// a local socket, speaking Gmail's dialect as RFC 3501 and Gmail's IMAP
// extensions describe it. The stories:
//   * it logs in, finds All Mail by its \All flag, opens it READ ONLY
//     (EXAMINE), searches with X-GM-RAW and fetches with BODY.PEEK, so
//     nothing is marked read;
//   * each email comes back whole (the literal), with the mailbox's own
//     received time;
//   * a refused login throws with the server's words and never the password;
//   * no match means no fetch;
//   * with several machines to go through, the first that reaches Gmail is
//     used, and only when none does is the mailbox unreadable.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, connect, type Server, type Socket } from "node:net";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { loadAppModule } from "../testing/fakeSupabase.ts";
import type * as Mail from "./mail.ts";

const mail = await loadAppModule<typeof Mail>("lib/cakeOrders/mail.ts");
const { headerOf, imapDate, imapMailbox, imapQuote, mailRoutes, throughSsh } = mail;

const PASSWORD = "abcd efgh ijkl mnop";
const EMAIL_1 = "From: Someone <a@example.test>\r\nSubject: =?UTF-8?B?Q2FrZSDwn46C?=\r\nMessage-ID: <one@example.test>\r\n\r\nFirst body\r\n";
const EMAIL_2 = "From: b@example.test\r\nSubject: Second\r\n  folded\r\n\r\nSecond body, with a } brace\r\n";

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

type Fake = { commands: string[]; port: number };

/**
 * A scripted Gmail: `loginOk` decides LOGIN; `uids` is what SEARCH finds;
 * `greeting` replaces its hello; `byeOnLogout` hangs up on LOGOUT without
 * finishing the command, as a server may; `onLogin` runs as LOGIN arrives.
 */
async function fakeGmail(opts: { loginOk?: boolean; uids?: number[]; greeting?: string; byeOnLogout?: boolean; onLogin?: () => void } = {}): Promise<Fake> {
  const fake: Fake = { commands: [], port: 0 };
  server = createServer((sock: Socket) => {
    sock.on("error", () => {
      /* a connection the job did not need, dropped before it read our hello */
    });
    sock.write(`${opts.greeting ?? "* OK Gimap ready"}\r\n`);
    let buf = "";
    sock.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      let at;
      while ((at = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 2);
        const [tag, ...rest] = line.split(" ");
        const cmd = rest.join(" ");
        fake.commands.push(cmd);
        if (cmd.startsWith("LOGIN")) {
          opts.onLogin?.();
          sock.write(opts.loginOk === false ? `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)\r\n` : `${tag} OK authenticated\r\n`);
        } else if (cmd.startsWith("LIST")) {
          sock.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n* LIST (\\All \\HasNoChildren) "/" "[Gmail]/All Mail"\r\n');
          sock.write(`${tag} OK Success\r\n`);
        } else if (cmd.startsWith("EXAMINE")) {
          sock.write(`* 2 EXISTS\r\n${tag} OK [READ-ONLY] Success\r\n`);
        } else if (cmd.startsWith("UID SEARCH")) {
          sock.write(`* SEARCH${(opts.uids ?? [41, 42]).map((u) => ` ${u}`).join("")}\r\n${tag} OK SEARCH completed\r\n`);
        } else if (cmd.startsWith("UID FETCH")) {
          const one = Buffer.from(EMAIL_1, "latin1");
          const two = Buffer.from(EMAIL_2, "latin1");
          sock.write(`* 1 FETCH (UID 41 INTERNALDATE "03-Nov-2026 23:10:07 -0500" BODY[]<0> {${one.length}}\r\n`);
          sock.write(one);
          sock.write(")\r\n");
          sock.write(`* 2 FETCH (UID 42 INTERNALDATE " 4-Nov-2026 09:02:00 +0000" BODY[]<0> {${two.length}}\r\n`);
          sock.write(two);
          sock.write(`)\r\n${tag} OK Success\r\n`);
        } else if (cmd.startsWith("LOGOUT")) {
          sock.write(opts.byeOnLogout ? "* BYE LOGOUT Requested\r\n" : `* BYE LOGOUT Requested\r\n${tag} OK 73 good day\r\n`);
          sock.end();
        } else {
          sock.write(`${tag} BAD unexpected\r\n`);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  fake.port = (server!.address() as { port: number }).port;
  return fake;
}

const reader = (fake: Fake) => imapMailbox({ user: "owner@example.test", password: PASSWORD, routes: [{ name: "fake", open: () => connect(fake.port, "127.0.0.1") }] });

test("logs in, opens All Mail read only, searches with X-GM-RAW and peeks at each email whole", async () => {
  const fake = await fakeGmail();
  const got = await reader(fake).search("to:orders@example.test newer_than:2d");
  assert.deepEqual(got, [
    { uid: 41, receivedAt: "2026-11-04T04:10:07.000Z", raw: EMAIL_1 },
    { uid: 42, receivedAt: "2026-11-04T09:02:00.000Z", raw: EMAIL_2 },
  ]);
  assert.deepEqual(fake.commands, [
    `LOGIN "owner@example.test" "${PASSWORD}"`,
    'LIST "" "*"',
    'EXAMINE "[Gmail]/All Mail"',
    'UID SEARCH X-GM-RAW "to:orders@example.test newer_than:2d"',
    "UID FETCH 41,42 (UID INTERNALDATE BODY.PEEK[]<0.262144>)",
    "LOGOUT",
  ]);
  assert.ok(!fake.commands.some((c) => /^(SELECT|STORE|COPY|MOVE|EXPUNGE)\b/.test(c)), "nothing that changes the mailbox");
});

test("no match: no fetch", async () => {
  const fake = await fakeGmail({ uids: [] });
  assert.deepEqual(await reader(fake).search("to:orders@example.test newer_than:2d"), []);
  assert.ok(!fake.commands.some((c) => c.startsWith("UID FETCH")));
});

test("a refused login throws with the server's words, never the password", async () => {
  const fake = await fakeGmail({ loginOk: false });
  await assert.rejects(reader(fake).search("x"), (e: Error) => {
    assert.match(e.message, /^IMAP login failed: NO \[AUTHENTICATIONFAILED\] Invalid credentials/);
    assert.ok(!e.message.includes(PASSWORD));
    return true;
  });
});

test("a server that never answers times out", async () => {
  server = createServer(() => {
    /* silent */
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const r = imapMailbox({ user: "u", password: "p", routes: [{ name: "fake", open: () => connect(port, "127.0.0.1") }], timeoutMs: 200 });
  await assert.rejects(r.search("x"), /did not answer/);
});

test("IMAP strings are quoted and escaped; a line break is refused", () => {
  assert.equal(imapQuote('a"b\\c'), '"a\\"b\\\\c"');
  assert.throws(() => imapQuote("a\r\nb"));
});

test("a server that does not greet as IMAP is refused before the login is sent", async () => {
  const fake = await fakeGmail({ greeting: "* BYE too many connections" });
  await assert.rejects(reader(fake).search("x"), /^Error: IMAP greeting: \* BYE too many connections/);
  assert.deepEqual(fake.commands, []);
});

test("only the newest 50 matching emails are fetched", async () => {
  const fake = await fakeGmail({ uids: Array.from({ length: 60 }, (_, i) => i + 1) });
  await reader(fake).search("x");
  const fetch = fake.commands.find((c) => c.startsWith("UID FETCH"))!;
  assert.equal(fetch.split(" ")[2], Array.from({ length: 50 }, (_, i) => i + 11).join(","));
});

test("a server that hangs up on LOGOUT still returns what was read", async () => {
  const fake = await fakeGmail({ byeOnLogout: true });
  assert.deepEqual((await reader(fake).search("x")).map((m) => m.uid), [41, 42]);
});

test("an IMAP date that cannot be read throws rather than guess", () => {
  assert.throws(() => imapDate("2026-11-03 15:40:07"), /unreadable IMAP date/);
  assert.throws(() => imapDate("03-Foo-2026 15:40:07 -0500"), /unreadable IMAP date/);
});

test("encoded headers: Q and B words decoded and joined, an unknown charset left as it is", () => {
  const raw = (subject: string) => `Subject: ${subject}\r\n\r\nbody\r\n`;
  assert.equal(headerOf(raw("=?iso-8859-1?Q?Caf=E9_order?="), "Subject"), "Café order");
  assert.equal(headerOf(raw("=?UTF-8?B?Q2FrZQ==?= =?UTF-8?B?IG9yZGVy?="), "Subject"), "Cake order");
  assert.equal(headerOf(raw("=?koi8-r?B?8NLJ18XU?="), "Subject"), "=?koi8-r?B?8NLJ18XU?=");
});

test("IMAP dates and headers", () => {
  assert.equal(imapDate("03-Nov-2026 15:40:07 -0500"), "2026-11-03T20:40:07.000Z");
  assert.equal(headerOf(EMAIL_1, "subject"), "Cake 🎂");
  assert.equal(headerOf(EMAIL_1, "Message-ID"), "<one@example.test>");
  assert.equal(headerOf(EMAIL_2, "Subject"), "Second folded");
  assert.equal(headerOf(EMAIL_2, "Message-ID"), "");
});

// --- through the Dell: `ssh -W imap.gmail.com:993 <host>` ------------------

/** A stand-in ssh: its pipes are one plain socket to the fake server. */
function fakeSsh(port: number) {
  const calls: { command: string; args: string[] }[] = [];
  let killed = 0;
  let onKill = () => {};
  const ended = new Promise<void>((resolve) => (onKill = resolve));
  const events = new EventEmitter();
  const spawn = (command: string, args: string[]) => {
    calls.push({ command, args });
    const sock = connect(port, "127.0.0.1");
    return { stdin: sock, stdout: sock, kill: () => { killed++; sock.destroy(); onKill(); }, once: (e: "error", fn: (err: Error) => void) => events.once(e, fn) };
  };
  /** Resolves when ssh is killed; a read that leaves ssh running never resolves it, so the test times out. */
  return { calls, spawn, events, killed: () => killed, ended };
}

test("through ssh: runs ssh -W to Gmail's IMAP port via the named host, reads the mailbox, then ends ssh", { timeout: 5000 }, async () => {
  const fake = await fakeGmail();
  const ssh = fakeSsh(fake.port);
  const box = imapMailbox({ user: "owner@example.test", password: PASSWORD, routes: [{ name: "dell-imap", open: throughSsh("dell-imap", { spawn: ssh.spawn, secure: (p) => p }) }] });
  const got = await box.search("to:orders@example.test");
  assert.equal(got.length, 2);
  assert.deepEqual(ssh.calls, [{ command: "ssh", args: ["-W", "imap.gmail.com:993", "dell-imap"] }]);
  await ssh.ended;
  assert.equal(ssh.killed(), 1);
});

test("through ssh: an ssh that cannot start fails the read with that reason", async () => {
  const ssh = { spawn: () => {
    const events = new EventEmitter();
    const child = { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, once: (e: "error", fn: (err: Error) => void) => events.once(e, fn) };
    setTimeout(() => events.emit("error", new Error("spawn ssh ENOENT")), 5);
    return child;
  } };
  const box = imapMailbox({ user: "u@example.test", password: PASSWORD, routes: [{ name: "dell-imap", open: throughSsh("dell-imap", { spawn: ssh.spawn, secure: (p) => p }) }], timeoutMs: 2000 });
  await assert.rejects(box.search("x"), /ssh to dell-imap could not start: spawn ssh ENOENT/);
});

test("through ssh: without a stand-in, the ssh pipe carries TLS that names imap.gmail.com, so the relay sees no plain IMAP", async () => {
  // The relay end of the pipe records what it is sent, then hangs up: a TLS
  // ClientHello (record type 0x16) whose SNI is Gmail's IMAP host, never a
  // plain-text IMAP command such as LOGIN.
  let seen = Buffer.alloc(0);
  server = createServer((sock: Socket) => {
    sock.on("data", (chunk) => {
      seen = Buffer.concat([seen, chunk]);
      sock.destroy();
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const ssh = fakeSsh((server.address() as { port: number }).port);
  const box = imapMailbox({ user: "u@example.test", password: PASSWORD, routes: [{ name: "dell-imap", open: throughSsh("dell-imap", { spawn: ssh.spawn }) }], timeoutMs: 2000 });
  await assert.rejects(box.search("x"));
  assert.equal(seen[0], 0x16, "a TLS handshake record");
  assert.ok(seen.includes(Buffer.from("imap.gmail.com")), "the handshake names imap.gmail.com");
});

test("through ssh: a host that could be read as an ssh option is refused", () => {
  assert.throws(() => throughSsh("-oProxyCommand=evil"), /not an ssh host name/);
  assert.throws(() => throughSsh("dell imap"), /not an ssh host name/);
  assert.throws(() => throughSsh(""), /not an ssh host name/);
});

test("the routes: CAKE_ORDERS_IMAP_SSH unset or blank goes straight to Gmail; a host goes through it; a bad one is named", async () => {
  assert.equal(mailRoutes({}), undefined);
  assert.equal(mailRoutes({ CAKE_ORDERS_IMAP_SSH: "  " }), undefined);
  assert.throws(() => mailRoutes({ CAKE_ORDERS_IMAP_SSH: "home-a,-oProxyCommand=evil" }), /^Error: CAKE_ORDERS_IMAP_SSH: not an ssh host name: "-oProxyCommand=evil"/);
  assert.deepEqual(mailRoutes({ CAKE_ORDERS_IMAP_SSH: " home-a, home-b home-c," })?.map((r) => r.name), ["home-a", "home-b", "home-c"]);
  const fake = await fakeGmail();
  const ssh = fakeSsh(fake.port);
  const routes = mailRoutes({ CAKE_ORDERS_IMAP_SSH: " dell-imap " }, { spawn: ssh.spawn, secure: (p) => p });
  assert.ok(routes);
  const got = await imapMailbox({ user: "owner@example.test", password: PASSWORD, routes }).search("to:orders@example.test");
  assert.equal(got.length, 2);
  assert.deepEqual(ssh.calls.map((c) => c.args), [["-W", "imap.gmail.com:993", "dell-imap"]]);
});

/** Home machines by what each does with the connection; `ended` lists the ones whose ssh was ended. */
function homes(port: number, does: Record<string, "relays" | "refuses" | "is silent" | "answers wrongly">) {
  const ended: string[] = [];
  const spawn = (_command: string, args: string[]) => {
    const host = args[2];
    const kill = () => ended.push(host);
    const once = () => undefined;
    if (does[host] === "relays") {
      const sock = connect(port, "127.0.0.1");
      return { stdin: sock, stdout: sock, kill, once };
    }
    const stdout = new PassThrough();
    if (does[host] === "refuses") stdout.end();
    if (does[host] === "answers wrongly") stdout.write("* BYE not here\r\n");
    return { stdin: new PassThrough(), stdout, kill, once };
  };
  const routes = mailRoutes({ CAKE_ORDERS_IMAP_SSH: Object.keys(does).join(",") }, { spawn, secure: (p) => p });
  return { ended, routes };
}

test("several machines: the mail is read through the one that reaches Gmail, whatever is wrong with the others and wherever it is listed", { timeout: 5000 }, async () => {
  for (const does of [
    { off: "refuses", hung: "is silent", wrong: "answers wrongly", up: "relays" },
    { up: "relays", wrong: "answers wrongly", hung: "is silent", off: "refuses" },
  ] as const) {
    const fake = await fakeGmail();
    const { ended, routes } = homes(fake.port, does);
    const got = await imapMailbox({ user: "owner@example.test", password: PASSWORD, routes }).search("x");
    assert.equal(got.length, 2);
    assert.equal(fake.commands.filter((c) => c.startsWith("LOGIN")).length, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...new Set(ended)].sort(), ["hung", "off", "up", "wrong"], "no ssh is left running");
    server?.close();
  }
});

test("several machines that all work: one login, not one each", async () => {
  const fake = await fakeGmail();
  const { routes } = homes(fake.port, { a: "relays", b: "relays", c: "relays" });
  assert.equal((await imapMailbox({ user: "owner@example.test", password: PASSWORD, routes }).search("x")).length, 2);
  assert.equal(fake.commands.filter((c) => c.startsWith("LOGIN")).length, 1);
});

test("several machines: the ones not used are closed before the login is sent", async () => {
  let endedAtLogin: string[] = [];
  const fake = await fakeGmail({ onLogin: () => (endedAtLogin = [...ended]) });
  const { ended, routes } = homes(fake.port, { hung: "is silent", up: "relays", wrong: "answers wrongly" });
  await imapMailbox({ user: "owner@example.test", password: PASSWORD, routes }).search("x");
  assert.deepEqual(endedAtLogin.sort(), ["hung", "wrong"]);
});

test("several machines, none reaching Gmail: the error says what happened at each", async () => {
  const { routes } = homes(0, { off: "refuses", hung: "is silent", wrong: "answers wrongly" });
  await assert.rejects(imapMailbox({ user: "u@example.test", password: PASSWORD, routes, timeoutMs: 1000 }).search("x"), {
    message:
      "no route reached the mailbox: off: the mail server closed the connection; " +
      "hung: the mail server did not answer within 1s; wrong: IMAP greeting: * BYE not here",
  });
});
