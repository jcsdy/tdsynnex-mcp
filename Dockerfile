# syntax=docker/dockerfile:1

# ---- build ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ---- runtime ----
FROM node:24-alpine
# Set by CI from the release tag (e.g. v1.1.1 -> 1.1.1); falls back to package.json
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION} \
    NODE_ENV=production \
    TRANSPORT=http \
    HOST=0.0.0.0 \
    PORT=8080 \
    ION_TOKEN_STORE=/data/ion-tokens.json
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# /data holds the rotated Ion refresh token; mount a volume here
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
