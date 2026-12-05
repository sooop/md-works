/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pwaPlugin } from './src/lib/pwa/plugin';

// 스탠드얼론 결과물의 파일명. 저장소 루트의 개발용 index.html 과 혼동되지 않도록 index.html 로 두지 않는다.
const STANDALONE_FILE = 'md-works.html';

function renameStandalone(): Plugin {
  let out = '';
  return {
    name: 'rename-standalone',
    apply: 'build',
    enforce: 'post',
    configResolved(cfg) { out = resolve(cfg.root, cfg.build.outDir); },
    closeBundle() {
      const from = resolve(out, 'index.html');
      if (existsSync(from)) renameSync(from, resolve(out, STANDALONE_FILE));
    },
  };
}

// mode: 'html' → 단일 HTML 파일(npm run build:html), 그 외(기본 npm run build) → 여러 파일의 정적 웹앱(PWA, 정적 호스팅용)
export default defineConfig(({ mode, command }) => {
  const single = mode === 'html';
  const env = loadEnv(mode, process.cwd(), ''); // 접두사 '' → VITE_ 가 아닌 변수(ANIMATIONS 등)도 읽는다
  // 애니메이션 빌드 옵션: 단일 HTML 만 `ANIMATIONS=off` 로 효과를 끈 채 빌드할 수 있다(결과물에서는 설정 토글도 숨는다).
  // 정적 빌드는 항상 켜 두고 설정 화면의 토글로 끈다.
  // pandoc.wasm 무결성 기대 해시. 못 찾으면 빈 문자열 → 런타임 검증 생략
  let wasmSha256 = '';
  try { wasmSha256 = createHash('sha256').update(readFileSync(fileURLToPath(new URL('./node_modules/pandoc-wasm/src/pandoc.wasm', import.meta.url)))).digest('hex'); } catch { /* 빌드는 계속한다 */ }
  const anim = !(single && /^(off|0|false)$/i.test(env.ANIMATIONS ?? ''));
  return {
    base: single ? '/' : './', // 정적 호스팅은 하위 경로에 올려도 동작하도록 상대 경로로 둔다
    plugins: [svelte(), ...(single ? [viteSingleFile(), renameStandalone()] : command === 'build' ? [pwaPlugin()] : [])],
    resolve: {
      // pandoc-wasm 의 exports 가 하위 경로 import 를 막아, 환경 무관 코어를 직접 가리킨다
      alias: { 'pandoc-wasm-core': fileURLToPath(new URL('./node_modules/pandoc-wasm/src/core.js', import.meta.url)) },
    },
    define: { __ANIM__: JSON.stringify(anim), __PWA__: JSON.stringify(!single && command === 'build'), __PANDOC_WASM_SHA256__: JSON.stringify(wasmSha256) },
    build: {
      outDir: single ? 'dist-html' : 'dist',
      emptyOutDir: true,
      target: 'es2022',
    },
    server: { port: 5273, host: env.DEV_HOST || '127.0.0.1' }, // 기본은 로컬 전용. 다른 기기 접속은 .env.development.local 의 DEV_HOST=0.0.0.0
    test: { testTimeout: 20000, hookTimeout: 20000, include: ['tests/**/*.test.ts'], exclude: ['node_modules/**', '.claude/**'] }, // 병렬 작업용 worktree 의 사본 테스트는 제외
  };
});
