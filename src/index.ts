#!/usr/bin/env node
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, VERSION } from "./server.js";
import {
  defaultSessionPath,
  deleteSession,
  readSession,
  RUN_COMMAND,
  SessionTokenSource,
  writeSession,
  type TokenSource,
} from "./session.js";
import { passwordLogin, revokeRefreshToken, TonalAuthError } from "./tonal/auth.js";
import { TonalClient } from "./tonal/client.js";
import { WorkoutLibrary } from "./tonal/library.js";
import { MovementCatalog } from "./tonal/movements.js";

const HELP = `tonal-mcp ${VERSION}: unofficial MCP server for Tonal

Usage:
  tonal-mcp           Start the MCP server on stdio (what MCP clients run)
  tonal-mcp login     Sign in to Tonal and save a session (tokens only, never your password)
  tonal-mcp logout    Revoke and delete the saved session
  tonal-mcp status    Show who is signed in

Environment:
  TONAL_EMAIL, TONAL_PASSWORD  Sign in without a saved session
  TONAL_MCP_READ_ONLY=true     Hide tools that change your Tonal account
  TONAL_MCP_SESSION_PATH       Session file location (default ${defaultSessionPath()})
`;

async function main(): Promise<void> {
  const command = process.argv.slice(2).find((arg) => arg !== "--stdio");
  switch (command) {
    case undefined:
      return serve();
    case "login":
      return login();
    case "logout":
      return logout();
    case "status":
      return status();
    case "--version":
    case "-v":
      console.log(VERSION);
      return;
    case "--help":
    case "-h":
    case "help":
      console.log(HELP);
      return;
    default:
      console.error(`Unknown command "${command}".\n\n${HELP}`);
      process.exitCode = 1;
  }
}

async function serve(): Promise<void> {
  const tokens = new SessionTokenSource({
    sessionPath: defaultSessionPath(),
    email: process.env.TONAL_EMAIL,
    password: process.env.TONAL_PASSWORD,
  });
  const client = new TonalClient(tokens);
  const readOnly = /^(1|true|yes)$/i.test(process.env.TONAL_MCP_READ_ONLY ?? "");
  const server = createServer(
    { client, catalog: new MovementCatalog(client), library: new WorkoutLibrary(client), now: () => new Date() },
    { readOnly },
  );
  await server.connect(new StdioServerTransport());
  // stdout carries the protocol; diagnostics go to stderr.
  console.error(`tonal-mcp ${VERSION} running on stdio${readOnly ? " (read-only)" : ""}`);
}

async function login(): Promise<void> {
  const email = process.env.TONAL_EMAIL || (await ask("Tonal email: "));
  const password = process.env.TONAL_PASSWORD || (await ask("Tonal password: ", { hidden: true }));
  if (!email || !password) throw new TonalAuthError("Email and password are both required.");

  const tokens = await passwordLogin(email, password);
  if (!tokens.refreshToken) throw new Error("Tonal did not return a refresh token, so the session could not be saved.");
  const fixed: TokenSource = {
    getToken: async () => tokens.idToken,
    refresh: async () => {
      throw new TonalAuthError("Tonal rejected the new sign-in token.");
    },
    userId: () => undefined,
    rememberUserId: async () => {},
  };
  const userId = await new TonalClient(fixed).userId();
  const path = defaultSessionPath();
  await writeSession(path, { version: 1, email, userId, ...tokens, refreshToken: tokens.refreshToken });
  console.log(`Signed in to Tonal as ${email}.`);
  console.log(`Session saved to ${path}. Your password was not stored.`);
  console.log(`\nAdd the server to your MCP client with the command: ${RUN_COMMAND}`);
}

async function logout(): Promise<void> {
  const path = defaultSessionPath();
  const session = await readSession(path).catch(() => null);
  if (session) await revokeRefreshToken(session.refreshToken);
  await deleteSession(path);
  console.log(session ? `Signed out ${session.email}.` : "No saved Tonal session.");
}

async function status(): Promise<void> {
  const path = defaultSessionPath();
  const session = await readSession(path);
  if (!session) {
    console.log(`Not signed in. Run \`${RUN_COMMAND} login\`. (Looked for ${path})`);
    return;
  }
  console.log(`Signed in as ${session.email}${session.userId ? ` (Tonal user ${session.userId})` : ""}.`);
  console.log(`Session file: ${path}`);
}

/** Prompts on stderr; `hidden` stops the terminal echoing what is typed. */
function ask(question: string, { hidden = false } = {}): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stderr.write(chunk, encoding);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY ?? false });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stderr.write("\n");
      resolve(answer.trim());
    });
    muted = hidden;
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
