import { firefox } from "playwright-core";

const endpoint = "ws://127.0.0.1:9333/";

try {
  const server = await firefox.launchServer({
    headless: false,
    host: "127.0.0.1",
    port: 9333,
    wsPath: "/",
  });

  console.log(`Playwright Firefox server ready: ${server.wsEndpoint()}`);
  console.log("Keep this terminal open while capturing. Ctrl+C stops Firefox.");
} catch (error) {
  console.error(`Could not start the Firefox server on ${endpoint}.`);
  console.error("Install the browser first with `npm run firefox:install`, then try again.");
  console.error(error);
  process.exitCode = 1;
}
