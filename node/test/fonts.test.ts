import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { linuxFontEnv, fontLaunchEnv } from "../src/fonts.js";

const withPlatform = (plat: string, fn: () => void) => {
  const orig = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: plat, configurable: true });
  try {
    fn();
  } finally {
    if (orig) Object.defineProperty(process, "platform", orig);
  }
};

function makeBundle() {
  const dir = mkdtempSync(join(tmpdir(), "ccfonts-"));
  const fonts = join(dir, "fonts");
  mkdirSync(fonts);
  writeFileSync(
    join(fonts, "fonts.conf.template"),
    "<fontconfig><dir>@FONTS_DIR@</dir><cachedir>@CACHE_DIR@</cachedir></fontconfig>",
  );
  return { exe: join(dir, "chrome"), fonts };
}

describe("linuxFontEnv", () => {
  it("returns {} on non-linux (fonts are a Linux-only concern)", () => {
    withPlatform("win32", () => {
      expect(linuxFontEnv(makeBundle().exe)).toEqual({});
    });
  });

  it("on linux, materializes a conf with substituted paths + returns FONTCONFIG_FILE", () => {
    withPlatform("linux", () => {
      const { exe, fonts } = makeBundle();
      const env = linuxFontEnv(exe);
      expect(env.FONTCONFIG_FILE).toBe(join(fonts, "fonts.generated.conf"));
      const conf = readFileSync(env.FONTCONFIG_FILE, "utf8");
      expect(conf).not.toContain("@FONTS_DIR@"); // placeholder substituted
      expect(conf).not.toContain("@CACHE_DIR@");
      expect(conf).toContain(fonts); // real fonts dir wired in
    });
  });

  it("returns {} on linux when the binary ships no fonts/ bundle", () => {
    withPlatform("linux", () => {
      const dir = mkdtempSync(join(tmpdir(), "ccnofont-"));
      expect(linuxFontEnv(join(dir, "chrome"))).toEqual({});
    });
  });
});

describe("fontLaunchEnv", () => {
  it("returns undefined when there's nothing to add (non-linux, no caller env)", () => {
    withPlatform("win32", () => {
      expect(fontLaunchEnv(makeBundle().exe)).toBeUndefined();
    });
  });

  it("merges process.env + bundled FONTCONFIG_FILE on linux; caller env wins", () => {
    withPlatform("linux", () => {
      const { exe } = makeBundle();
      const env = fontLaunchEnv(exe, { MYVAR: "1" });
      expect(env).toBeDefined();
      expect(String(env!.FONTCONFIG_FILE)).toContain("fonts.generated.conf");
      expect(env!.MYVAR).toBe("1"); // caller-supplied
      expect(env!.PATH).toBeDefined(); // process.env included (Playwright replaces env when set)
    });
  });

  it("still passes a caller env through on non-linux (no font bundle)", () => {
    withPlatform("win32", () => {
      const env = fontLaunchEnv(makeBundle().exe, { MYVAR: "x" });
      expect(env?.MYVAR).toBe("x");
      expect("FONTCONFIG_FILE" in (env ?? {})).toBe(false);
    });
  });
});

describe("linuxFontEnv pack mode", () => {
  it("wires the real pack + clones fallback, drops clone substitution", () => {
    withPlatform("linux", () => {
      const { exe, fonts } = makeBundle();
      const pack = mkdtempSync(join(tmpdir(), "ccpack-"));
      writeFileSync(join(pack, "arial.ttf"), "x");
      const env = linuxFontEnv(exe, pack);
      const conf = readFileSync(env.FONTCONFIG_FILE, "utf8");
      expect(conf).toContain(pack);          // real pack wired
      expect(conf).toContain(fonts);         // clones as fallback
      expect(conf).not.toContain("Arimo");   // no forced clone substitution in pack mode
      expect(conf).toContain("Segoe UI");    // generics prefer real families
    });
  });

  it("fontLaunchEnv threads the pack dir", () => {
    withPlatform("linux", () => {
      const { exe } = makeBundle();
      const pack = mkdtempSync(join(tmpdir(), "ccpack2-"));
      writeFileSync(join(pack, "arial.ttf"), "x");
      const env = fontLaunchEnv(exe, undefined, pack)!;
      const conf = readFileSync(env.FONTCONFIG_FILE as string, "utf8");
      expect(conf).toContain(pack);
    });
  });
});

describe("font cache directory", () => {
  it("is named ant0-fc-cache under the temp dir (conf written for the cachedir)", () => {
    const pack = mkdtempSync(join(tmpdir(), "ant0-pack-test-"));
    try {
      withPlatform("linux", () => {
        const { exe } = makeBundle();
        const env = linuxFontEnv(exe, pack);
        expect(env.FONTCONFIG_FILE).toBe(join(tmpdir(), "ant0-fc-cache", "fonts.pack.conf"));
        expect(readFileSync(env.FONTCONFIG_FILE!, "utf8")).toContain(join(tmpdir(), "ant0-fc-cache"));
      });
    } finally {
      rmSync(pack, { recursive: true, force: true });
    }
  });
});

describe("linuxFontEnv persona OS", () => {
  const addLinuxTemplate = (fonts: string) =>
    writeFileSync(
      join(fonts, "fonts.conf.linux.template"),
      "<fontconfig><!--linux--><dir>@FONTS_DIR@</dir><cachedir>@CACHE_DIR@</cachedir></fontconfig>",
    );

  it("a Linux persona renders the Linux template to its own generated file", () => {
    withPlatform("linux", () => {
      const { exe, fonts } = makeBundle();
      addLinuxTemplate(fonts);
      const env = linuxFontEnv(exe, undefined, "linux");
      expect(env.FONTCONFIG_FILE).toBe(join(fonts, "fonts.generated.linux.conf"));
      const conf = readFileSync(env.FONTCONFIG_FILE, "utf8");
      expect(conf).toContain("<!--linux-->");
      expect(conf).not.toContain("@FONTS_DIR@");
      expect(conf).toContain(fonts);
    });
  });

  it("a Windows persona or none keeps the default template", () => {
    withPlatform("linux", () => {
      const { exe, fonts } = makeBundle();
      addLinuxTemplate(fonts);
      for (const os of [undefined, "windows"]) {
        const env = linuxFontEnv(exe, undefined, os);
        expect(env.FONTCONFIG_FILE).toBe(join(fonts, "fonts.generated.conf"));
        expect(readFileSync(env.FONTCONFIG_FILE, "utf8")).not.toContain("<!--linux-->");
      }
    });
  });

  it("falls back to the default template when the Linux one is missing", () => {
    withPlatform("linux", () => {
      const { exe, fonts } = makeBundle();
      expect(linuxFontEnv(exe, undefined, "linux").FONTCONFIG_FILE).toBe(join(fonts, "fonts.generated.conf"));
    });
  });

  it("fontLaunchEnv threads the persona OS", () => {
    withPlatform("linux", () => {
      const { exe, fonts } = makeBundle();
      addLinuxTemplate(fonts);
      const env = fontLaunchEnv(exe, undefined, undefined, "linux")!;
      expect(env.FONTCONFIG_FILE).toBe(join(fonts, "fonts.generated.linux.conf"));
    });
  });
});
