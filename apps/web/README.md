# AntiForge web app

Next.js 16 dashboard: sign-in, onboarding, inbox with human takeover, web-chat playground, CRM connection and insights.
It talks to the AntiForge API only through `src/app/api/af/[...path]/route.ts`, which adds the signed-in user's API key
from an httpOnly cookie. The browser never sees the API URL or any key.

```bash
npm install
API_URL=http://localhost:4000 npm run dev    # http://localhost:3000
npm run build && npm run lint
```

Environment: `API_URL` (server-side only). See the repository README for the full stack and AWS Amplify deployment.
