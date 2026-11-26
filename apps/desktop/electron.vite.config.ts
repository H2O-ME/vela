import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * electron-vite 配置。
 *
 * 三段构建：main（Node）、preload（受限上下文）、renderer（浏览器）。
 * 关键点：
 * - main 的依赖全部 external：Host 需要真实的 node:sqlite / node-pty 原生绑定，
 *   一旦被 bundle 进单文件就会出现动态 require 失败。
 * - renderer 不 external：UI 代码要完整打包，否则 workspace 包的 .ts 源码
 *   无法被浏览器直接加载。
 */
export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({
        // workspace 包必须打进产物：它们在 node_modules 里只是指向 .ts 源码的符号链接，
        // Electron runtime 无法直接 require TypeScript。
        exclude: ["@vela/services", "@vela/rpc", "@vela/shared", "@vela/agent-core", "@vela/provider", "@vela/db"],
      }),
    ],
    build: {
      outDir: "out/main",
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/main/index.ts"),
          // Host 是独立的 utilityProcess 入口，必须单独产出可执行 chunk。
          // 若只作为 index 的依赖被内联，utilityProcess.fork 找不到它。
          host: resolve(__dirname, "src/main/host.ts"),
        },
        // 原生模块与 Node 内置一律外置，由 Electron runtime 解析。
        external: ["node:sqlite", "node-pty", "@lydell/node-pty"],
        output: {
          format: "es",
          entryFileNames: "[name].js",
          // 依赖方（services/provider 等）单独成块，避免所有内容挤进一个文件后
          // 出现不可读的巨型 chunk，也便于排查是哪个包引入的问题。
          chunkFileNames: "chunks/[name]-[hash].js",
        },
      },
    },
  },
  preload: {
    plugins: [
      // 与 main 同理：workspace 包的 exports 指向 .ts 源码，外置后 preload 的 CJS
      // require 会报 "module not found"。preload 只用到 channels 里的常量，打进产物。
      externalizeDepsPlugin({ exclude: ["@vela/shared"] }),
    ],
    build: {
      outDir: "out/preload",
      rollupOptions: {
        input: { index: resolve(__dirname, "src/preload/index.ts") },
        // preload 必须是 CJS：sandbox 环境下无法加载 ESM preload。
        output: { format: "cjs", entryFileNames: "index.cjs" },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@renderer": resolve(__dirname, "src/renderer/src"),
      },
    },
    build: {
      outDir: resolve(__dirname, "out/renderer"),
      rollupOptions: {
        input: { index: resolve(__dirname, "src/renderer/index.html") },
      },
    },
  },
});
