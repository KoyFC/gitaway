import express from "express";
import { createApp } from "#utils/create-app.js";

const host = process.env.GITAWAY_HOST ?? "127.0.0.1";
const port = Number(process.env.GITAWAY_PORT ?? 8420);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("GITAWAY_PORT must be an integer from 1 to 65535");
}

const app = express();

createApp(app);

app.listen(port, host, (error) => {
  // Express 5 also calls this when listening fails
  if (error) {
    throw error;
  }
  console.log(`API listening on http://${host}:${port}`);
});
