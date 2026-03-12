import "dotenv/config";
import { randomUUID } from "node:crypto";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";

const PORT = parseInt(process.env.PORT || "3888", 10);

const app = express();
app.use(express.json());

// Map of session ID → { transport, server }
const sessions = new Map<
  string,
  { transport: StreamableHTTPServerTransport; server: ReturnType<typeof createServer> }
>();

// Handle all MCP requests on /mcp
app.all("/mcp", async (req, res) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;

  if (req.method === "DELETE") {
    if (sessionId && sessions.has(sessionId)) {
      const session = sessions.get(sessionId)!;
      await session.transport.close();
      sessions.delete(sessionId);
    }
    res.status(200).end();
    return;
  }

  // For GET and POST: route to existing session or create new one
  if (sessionId && sessions.has(sessionId)) {
    const session = sessions.get(sessionId)!;
    await session.transport.handleRequest(req, res, req.body);
    return;
  }

  // No session or unknown session — create a new one (only on POST for initialization)
  if (req.method === "POST") {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
    });

    const server = createServer();
    await server.connect(transport);

    // After connect, the transport has a session ID
    const newSessionId = transport.sessionId;
    if (newSessionId) {
      sessions.set(newSessionId, { transport, server });

      transport.onclose = () => {
        if (newSessionId) sessions.delete(newSessionId);
      };
    }

    await transport.handleRequest(req, res, req.body);
    return;
  }

  // GET without a valid session
  res.status(400).json({ error: "Invalid or missing session ID" });
});

// Health check
app.get("/health", (_req, res) => {
  res.json({ status: "ok", sessions: sessions.size });
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`Tonal MCP server running at http://127.0.0.1:${PORT}/mcp`);
});
