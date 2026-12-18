import { defineCommand } from "citty";
import * as p from "@clack/prompts";
import { buildServices } from "../wiring.js";

export const importCommand = defineCommand({
  meta: { name: "import", description: "Import a URL into Amber" },
  args: {
    url: { type: "positional", description: "Web page URL to capture", required: true },
    force: { type: "boolean", description: "Skip dedup and re-capture, keeping original id if it exists", default: false },
  },
  async run({ args }) {
    const { importService, readService, deleteCapture, dataDir, dispose } = buildServices();
    const spin = p.spinner();
    const onProgress = (msg: string) => spin.message(msg);
    // Share text from apps wraps the URL ("96 【title】 😆 code 😆 https://..."); extract it.
    const matched = args.url.match(/https?:\/\/\S+/);
    const url = matched ? matched[0] : args.url;
    spin.start(`Importing ${url}`);
    try {
      if (!matched) {
        throw new Error(`No URL found in input. Paste the page URL (quoted, or the full share text).`);
      }
      let id: string;
      if (args.force) {
        const existing = await readService.findBySourceUrl(url);
        if (existing) {
          await deleteCapture(existing.id);
          id = await importService.run(url, {
            forceId: existing.id,
            initialInboxAt: existing.inboxAt ?? null,
            onProgress,
          });
        } else {
          id = await importService.run(url, { onProgress });
        }
      } else {
        id = await importService.run(url, { onProgress });
      }

      spin.stop(`Imported as ${id}`);
      p.log.info(`Saved to ${dataDir}/captures/${id}.json`);

      const saved = await readService.get(id);
      if (saved && saved.content.trim().length === 0) {
        p.log.warn("Content is empty — the page may block bots, require login, or be behind a paywall.");
        p.log.info("Tip: try dino with browser mode (patchright) for gated pages.");
      }
    } catch (err) {
      spin.stop("Import failed");
      p.log.error((err as Error).message);
      process.exitCode = 1;
    } finally {
      await dispose();
    }
  },
});
