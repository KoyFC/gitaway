import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Express, Router } from "express";
import { limitBody } from "#middlewares/body.middleware.js";
import { errorMiddleware } from "#middlewares/error.middleware.js";
import { allowGetAndPost, pageHeaders, requireOwnHost } from "#middlewares/page.middleware.js";
import { HttpError } from "#utils/http-error.js";

// Only these files, never a whole folder
const FILES = [
  { path: "/", name: "index.html", type: "html" },
  { path: "/style.css", name: "style.css", type: "css" },
  { path: "/main.js", name: "main.js", type: "js" },
];

export type PageAppOptions = {
  // Where the built files of the page are
  folder: string;
  routes: Router;
};

// The app of the local page, apart from the API: nothing of one is in the other
export function createPageApp(app: Express, { folder, routes }: PageAppOptions): Express {
  app.disable("x-powered-by");
  app.disable("etag");
  app.use(pageHeaders, requireOwnHost, allowGetAndPost, limitBody);

  // Read once. Not sendFile, whose errors have the path of the file.
  const files = FILES.map((file) => ({ ...file, content: readFile(join(folder, file.name)) }));
  if (files.some(({ content }) => content === null)) {
    console.warn("The local page is not built, so it can't be shown. Run: npm run build:page");
  }
  for (const { path, type, content } of files) {
    app.get(path, (_req, res) => {
      if (content === null) {
        throw new HttpError(404, "The page is not built. Run: npm run build:page");
      }
      res.type(type).send(content);
    });
  }

  app.use("/page/api", routes);

  app.use(() => {
    throw new HttpError(404, "Route not found");
  });
  app.use(errorMiddleware);

  return app;
}

function readFile(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}
