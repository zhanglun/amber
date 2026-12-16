import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Asset, RawCapture } from "@amber/domain";

const execFileAsync = promisify(execFile);

// Node 的 fetch/undici 直连 syndication 和 pbs.twimg.com 会被连接重置，
// 系统 curl 可以。抓取走 curl，避免给用户多配一层代理。
async function curlFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  const args = ["-sS", "--fail-with-body", "-L", "--max-time", "30", "-w", "\n%{http_code}"];
  headers.forEach((value, key) => args.push("-H", `${key}: ${value}`));
  args.push(String(input));

  try {
    const { stdout } = await execFileAsync("curl", args, { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 });
    const split = stdout.lastIndexOf(10);
    const status = Number(stdout.subarray(split + 1).toString());
    const body = stdout.subarray(0, split);
    return new Response(new Uint8Array(body), { status: Number.isFinite(status) ? status : 200 });
  } catch (error) {
    const stdout = Buffer.isBuffer((error as { stdout?: unknown }).stdout)
      ? (error as { stdout: Buffer }).stdout
      : undefined;
    if (stdout) {
      const split = stdout.lastIndexOf(10);
      const status = Number(stdout.subarray(split + 1).toString());
      if (status >= 400) {
        return new Response(new Uint8Array(stdout.subarray(0, split)), { status });
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`fetch failed: ${message}`);
  }
}

// X 的帖子页是登录墙，通用抓取拿不到正文。官方嵌入用的 syndication 接口不需要登录。
const TWEET_HOSTS = new Set(["x.com", "twitter.com", "mobile.x.com", "mobile.twitter.com"]);

const SYNDICATION_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface TweetUrl {
  url?: string;
  expanded_url?: string;
}

interface TweetMedia {
  type?: string;
  url?: string;
  media_url_https?: string;
}

interface Tweet {
  text?: string;
  created_at?: string;
  user?: { name?: string; screen_name?: string };
  entities?: { urls?: TweetUrl[]; media?: TweetMedia[] };
  mediaDetails?: TweetMedia[];
  photos?: { url?: string }[];
  quoted_tweet?: Tweet;
  note_tweet?: { text?: string };
}

/** 从帖子链接取出 status id；不是帖子链接返回 null。 */
export function tweetIdFromUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "");
  if (!TWEET_HOSTS.has(host)) return null;
  return url.pathname.match(/\/status(?:es)?\/(\d+)/)?.[1] ?? null;
}

function authorOf(tweet: Tweet): string | undefined {
  const name = tweet.user?.name?.trim();
  const handle = tweet.user?.screen_name?.trim();
  if (name && handle) return `${name} (@${handle})`;
  if (handle) return `@${handle}`;
  return name || undefined;
}

/** 展开正文里的外链，去掉指向配图的 t.co。 */
export function tweetText(tweet: Tweet): string {
  let text = tweet.note_tweet?.text || tweet.text || "";
  for (const link of tweet.entities?.urls ?? []) {
    if (link.url && link.expanded_url) text = text.split(link.url).join(link.expanded_url);
  }
  for (const media of tweet.entities?.media ?? []) {
    if (media.url) text = text.split(media.url).join("");
  }
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 一组图的全部地址。entities.media 通常只有第一张，要以 mediaDetails 为准。 */
export function tweetPhotoUrls(tweet: Tweet): string[] {
  const detailed = (tweet.mediaDetails ?? [])
    .map((media) => media.media_url_https)
    .filter((url): url is string => Boolean(url));
  if (detailed.length > 0) return detailed;
  return (tweet.photos ?? []).map((photo) => photo.url).filter((url): url is string => Boolean(url));
}

function originalSize(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "pbs.twimg.com" && !parsed.searchParams.has("name")) {
      parsed.searchParams.set("name", "orig");
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

async function downloadImages(
  urls: string[],
  start: number,
  fetchImpl: FetchLike,
): Promise<{ markdown: string; assets: Asset[] }> {
  const downloaded = await Promise.all(
    urls.map(async (url) => {
      const resp = await fetchImpl(originalSize(url), {
        headers: { "User-Agent": SYNDICATION_UA, Referer: "https://x.com/" },
      });
      if (!resp.ok) return null;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.length === 0) return null;
      const header = resp.headers.get("content-type")?.split(";")[0]?.trim();
      return { data: bytes, contentType: header || "image/jpeg" };
    }),
  );

  const assets: Asset[] = [];
  const lines: string[] = [];
  for (const image of downloaded) {
    if (!image) continue;
    const index = start + assets.length;
    assets.push({ placeholder: `amber-asset:${index}`, ...image });
    lines.push(`![](amber-asset:${index})`);
  }
  return { markdown: lines.join("\n\n"), assets };
}

async function renderTweet(
  tweet: Tweet,
  heading: string | undefined,
  fetchImpl: FetchLike,
  start: number,
): Promise<{ markdown: string; assets: Asset[] }> {
  const text = tweetText(tweet);
  const images = await downloadImages(tweetPhotoUrls(tweet), start, fetchImpl);
  const blocks = [heading, text, images.markdown].filter((part) => part && part.trim());
  return { markdown: blocks.join("\n\n"), assets: images.assets };
}

/**
 * 抓取一条公开帖子。不是 X 帖子链接时返回 null，交给通用抓取。
 * 引用的帖子只展开一层。
 */
export async function captureTweet(
  input: string,
  fetchImpl: FetchLike = curlFetch,
): Promise<RawCapture | null> {
  const id = tweetIdFromUrl(input);
  if (!id) return null;

  let resp: Response;
  try {
    resp = await fetchImpl(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${id}`, {
      headers: { "User-Agent": SYNDICATION_UA, Referer: "https://platform.twitter.com/" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`X 帖子抓取失败：${message}`);
  }
  if (!resp.ok) throw new Error(`X 帖子抓取失败：syndication ${resp.status}`);

  const tweet = (await resp.json()) as Tweet;
  const own = await renderTweet(tweet, undefined, fetchImpl, 0);
  const quoted = tweet.quoted_tweet
    ? await renderTweet(
        tweet.quoted_tweet,
        `### 引用 ${authorOf(tweet.quoted_tweet) ?? ""}`.trim(),
        fetchImpl,
        own.assets.length,
      )
    : null;

  const markdown = [own.markdown, quoted?.markdown].filter(Boolean).join("\n\n");
  if (!markdown.trim()) throw new Error("X 帖子抓取失败：没有正文或图片");

  const text = tweetText(tweet);
  const handle = tweet.user?.screen_name;
  return {
    title: text.split("\n")[0]?.slice(0, 80) || (handle ? `@${handle}` : input),
    markdown,
    author: authorOf(tweet),
    publishedAt: tweet.created_at,
    assets: [...own.assets, ...(quoted?.assets ?? [])],
  };
}
