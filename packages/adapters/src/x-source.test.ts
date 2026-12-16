import { afterEach, describe, expect, it, vi } from "vitest";
import { captureTweet, tweetIdFromUrl, tweetPhotoUrls, tweetText } from "./x-source.js";

describe("tweetIdFromUrl", () => {
  it("reads a status id from x.com and twitter.com", () => {
    expect(tweetIdFromUrl("https://x.com/Tz_2022/status/2132990943318167778")).toBe("2132990943318167778");
    expect(tweetIdFromUrl("https://twitter.com/a/status/20?s=20")).toBe("20");
    expect(tweetIdFromUrl("https://www.x.com/a/statuses/20")).toBe("20");
  });

  it("ignores anything that is not a post", () => {
    expect(tweetIdFromUrl("https://example.com/status/20")).toBeNull();
    expect(tweetIdFromUrl("https://x.com/Tz_2022")).toBeNull();
    expect(tweetIdFromUrl("not a url")).toBeNull();
  });
});

describe("tweetText", () => {
  it("drops the media short link and expands other links", () => {
    expect(
      tweetText({
        text: "hello https://t.co/AAA https://t.co/BBB",
        entities: {
          urls: [{ url: "https://t.co/AAA", expanded_url: "https://example.com/a" }],
          media: [{ url: "https://t.co/BBB" }],
        },
      }),
    ).toBe("hello https://example.com/a");
  });

  it("prefers the long note text", () => {
    expect(tweetText({ text: "short", note_tweet: { text: "the full note" } })).toBe("the full note");
  });
});

describe("tweetPhotoUrls", () => {
  it("keeps every photo in mediaDetails, not just the first entity", () => {
    expect(
      tweetPhotoUrls({
        entities: { media: [{ url: "https://t.co/only-one" }] },
        mediaDetails: [
          { media_url_https: "https://pbs.twimg.com/media/a.jpg" },
          { media_url_https: "https://pbs.twimg.com/media/b.jpg" },
        ],
      }),
    ).toEqual(["https://pbs.twimg.com/media/a.jpg", "https://pbs.twimg.com/media/b.jpg"]);
  });
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("captureTweet", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns null for a normal page", async () => {
    const fetchMock = vi.fn();
    expect(await captureTweet("https://example.com/a", fetchMock)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("saves the text plus every photo, including the quoted post", async () => {
    const tweet = {
      text: "翻译版 https://t.co/IMG",
      created_at: "2026-12-16T00:07:24.000Z",
      user: { name: "Tz", screen_name: "Tz_2022" },
      entities: { media: [{ url: "https://t.co/IMG" }] },
      mediaDetails: [
        { media_url_https: "https://pbs.twimg.com/media/one.jpg" },
        { media_url_https: "https://pbs.twimg.com/media/two.jpg" },
      ],
      quoted_tweet: {
        text: "original",
        user: { name: "BookNote", screen_name: "BookNoteApp" },
        mediaDetails: [{ media_url_https: "https://pbs.twimg.com/media/quoted.jpg" }],
      },
    };
    const fetchMock = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
      if (String(url).includes("tweet-result")) return jsonResponse(tweet);
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    });

    const raw = await captureTweet("https://x.com/Tz_2022/status/2132990943318167778", fetchMock);
    expect(raw!.title).toBe("翻译版");
    expect(raw!.author).toBe("Tz (@Tz_2022)");
    expect(raw!.publishedAt).toBe("2026-12-16T00:07:24.000Z");
    expect(raw!.markdown).toContain("翻译版");
    expect(raw!.markdown).not.toContain("t.co");
    expect(raw!.markdown).toContain("引用 BookNote (@BookNoteApp)");
    expect(raw!.markdown).toContain("original");
    expect(raw!.assets).toHaveLength(3);
    expect(raw!.markdown).toContain("![](amber-asset:0)");
    expect(raw!.markdown).toContain("![](amber-asset:2)");
    expect(String(fetchMock.mock.calls[1][0])).toContain("name=orig");
  });

  it("throws when syndication is unavailable", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 404 }));
    await expect(captureTweet("https://x.com/a/status/20", fetchMock)).rejects.toThrow("404");
  });
});
