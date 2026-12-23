import fs from "node:fs";
import path from "node:path";
import helmet from "helmet";
import express from "express";
import { fileURLToPath } from "node:url";
import { renderSSRHead } from "@unhead/ssr";

const isTest = process.env.NODE_ENV === "test" || !!process.env.VITE_TEST_BUILD;
const APP_NODE_PORT = process.env.APP_NODE_PORT || 8080;

const DDEV_URL = process.env.DDEV_PROJECT + ".ddev.site";

async function createServer(
  root = process.cwd(),
  isProd = process.env.NODE_ENV === "production",
) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const resolve = (p) => path.resolve(__dirname, p);

  const indexProd = isProd
    ? fs.readFileSync(resolve("dist/client/index.html"), "utf8")
    : "";

  const manifest = isProd
    ? JSON.parse(
        fs.readFileSync(resolve("./dist/client/.vite/ssr-manifest.json"), "utf8"),
      )
    : {};

  const app = express();

  /**
   * @type {import("vite").ViteDevServer}
   */
  let vite;
  if (!isProd) {
    vite = await (
      await import("vite")
    ).createServer({
      root,
      logLevel: isTest ? "error" : "info",
      appType: "custom",
      server: {
        middlewareMode: true,
        watch: {
          // During tests we edit the files too fast and sometimes chokidar
          // misses change events, so enforce polling for consistency
          usePolling: true,
          interval: 100,
        },
      },
    });
    // use vite's connect instance as middleware
    app.use(vite.middlewares);
    app.use(
      helmet({
        contentSecurityPolicy: {
          directives: {
            "default-src": ["'self'", DDEV_URL],
            "script-src": ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
            "connect-src": ["'self'", DDEV_URL, "wss://" + DDEV_URL + ":24678"],
            "img-src": ["'self'", "data:"],
          },
        },
        crossOriginResourcePolicy: false,
        crossOriginEmbedderPolicy: false,
      }),
    );
  } else {
    app.use(
      helmet({
        contentSecurityPolicy: {
          directives: {
            "default-src": ["'self'"],
            "base-uri": ["'none'"],
            "font-src": ["'self'"],
            "form-action": ["'none'"],
            "frame-ancestors": ["'none'"],
            "img-src": ["'self'", "data:"],
            "object-src": ["'none'"],
            "script-src": ["'self'"],
            "script-src-attr": ["'none'"],
            "style-src": ["'self'"],
            "upgrade-insecure-requests": [],
            "connect-src": ["'self'"],
            "frame-src": ["'none'"],
          },
        },
        crossOriginResourcePolicy: false,
        crossOriginEmbedderPolicy: false,
      }),
    );
    app.use((await import("compression")).default());
    app.use(
      (await import("serve-static")).default(resolve("dist/client"), {
        index: false,
        maxAge: "90 days",
      }),
    );
  }

  app.use("/{*splat}", async (req, res) => {
    try {
      const url = req.originalUrl;

      let template, render;
      if (!isProd) {
        // always read fresh template in dev
        template = fs.readFileSync(resolve("index.html"), "utf-8");
        template = await vite.transformIndexHtml(url, template);
        render = (await vite.ssrLoadModule("/src/entry-server.js")).render;
      } else {
        template = indexProd;
        render = (await import("./dist/server/entry-server.js")).render;
      }

      const [appHtml, preloadLinks, ctx, router, head] = await render(
        url,
        manifest,
      );

      if (!ctx.teleports) {
        ctx.teleports = {};
      }

      let html = template
        .replace(`<!--preload-links-->`, preloadLinks)
        .replace(`<!--app-html-->`, appHtml)
        .replace(`{{ locale }}`, router.currentRoute.value.params.locale || "");

      const headPayload = await renderSSRHead(head);
      Object.entries(headPayload).forEach(([key, value]) => {
        html = html.replace(`{{ ${key} }}`, value);
        html = html.replace(`<!--${key}-->`, value);
      });

      res.status(200).set({ "Content-Type": "text/html" }).end(html);
    } catch (e) {
      console.log(e);

      if (process.env.NODE_ENV === "production") {
        res.status(500).end("An error occured");
      } else {
        vite && vite.ssrFixStacktrace(e);
        res.status(500).end(e.stack);
      }
    }
  });

  return { app, vite };
}

if (!isTest) {
  createServer()
    .then(({ app }) =>
      app.listen(APP_NODE_PORT, () => {
        console.log(process.env.DDEV_PRIMARY_URL);
      }),
    )
    .catch(undefined);
}
