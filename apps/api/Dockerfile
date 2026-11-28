# Build context: repository root (the API needs templates/ and db/migrations/).
#   docker build -f apps/api/Dockerfile -t antiforge-api .
FROM node:22-alpine

WORKDIR /app/apps/api
COPY apps/api/package.json apps/api/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY apps/api/src ./src
COPY templates /app/templates
COPY db /app/db

ENV NODE_ENV=production PORT=4000
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:4000/health || exit 1
CMD ["node", "src/server.js"]
