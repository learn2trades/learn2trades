import { ContentType } from "@prisma/client";
import {
  ContentManagementError,
  getContentAdapters,
  MAX_EBOOK_BYTES,
  MAX_VIDEO_BYTES,
  validateUpload,
} from "./content.js";

describe("content upload validation", () => {
  it("uses local fake adapters only in development and tests", () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(() => getContentAdapters()).toThrow(
        "Private storage and video provider integrations are not configured",
      );
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it("accepts valid PDF, MP4, and WebM signatures", () => {
    expect(() =>
      validateUpload(
        ContentType.EBOOK,
        "market-guide.pdf",
        "application/pdf",
        1024,
        Buffer.from("%PDF-1.7"),
      ),
    ).not.toThrow();
    expect(() =>
      validateUpload(
        ContentType.VIDEO,
        "lesson.mp4",
        "video/mp4",
        1024,
        Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]),
      ),
    ).not.toThrow();
    expect(() =>
      validateUpload(
        ContentType.VIDEO,
        "lesson.webm",
        "video/webm",
        1024,
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      ),
    ).not.toThrow();
  });

  it("rejects wrong extensions, MIME types, and file signatures", () => {
    const invalidUploads = [
      () =>
        validateUpload(ContentType.EBOOK, "guide.txt", "text/plain", 10, Buffer.from("%PDF-1.7")),
      () =>
        validateUpload(
          ContentType.EBOOK,
          "guide.pdf",
          "application/pdf",
          10,
          Buffer.from("not a PDF"),
        ),
      () =>
        validateUpload(
          ContentType.VIDEO,
          "lesson.mp4",
          "video/webm",
          10,
          Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]),
        ),
    ];
    for (const upload of invalidUploads) {
      expect(upload).toThrow(ContentManagementError);
    }
  });

  it("rejects files above the per-type size limits", () => {
    expect(() =>
      validateUpload(
        ContentType.EBOOK,
        "guide.pdf",
        "application/pdf",
        MAX_EBOOK_BYTES + 1,
        Buffer.from("%PDF-1.7"),
      ),
    ).toThrow("20 MB or smaller");
    expect(() =>
      validateUpload(
        ContentType.VIDEO,
        "lesson.mp4",
        "video/mp4",
        MAX_VIDEO_BYTES + 1,
        Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]),
      ),
    ).toThrow("500 MB or smaller");
  });
});
