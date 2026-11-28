# Frontend

Tauri 2, React, TypeScript, Vite, TailwindCSS, Zustand, React Router, React Query, Framer Motion and Lucide desktop frontend for Aether AI.

## Structure

- `src/components/` - UI: chat, dock panels, floating browser, auth (sign-in), monitor, voice avatar.
- `src/layouts/`, `src/pages/`, `src/routes.tsx` - Desktop shell and routes.
- `src/hooks/` - Chat, voice, monitoring and browser hooks.
- `src/services/` - API client, auth session + request interceptor, chat sessions.
- `src/stores/` - Zustand stores (browser, monitoring, settings, dock).
- `src/voice/` - Voice engine and natural-language browser commands.
- `src/styles/` - Global styles and Tailwind entry points.
- `src-tauri/` - Rust desktop shell: native floating-browser tabs, bundled-backend launcher, icons.

Scripts: `npm run tauri:dev` (desktop app with hot reload), `npm run tauri:build`
(Windows installer — see ../production.md), `npm test`, `npm run typecheck`, `npm run lint`.

