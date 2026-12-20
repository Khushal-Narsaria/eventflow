FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --workspace @eventflow/api --include-workspace-root=false
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY database database
ENV NODE_ENV=production
EXPOSE 4000
USER node
CMD ["sh", "-c", "node database/migrate.js && node apps/api/src/server.js"]
