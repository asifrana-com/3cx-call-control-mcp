# syntax=docker/dockerfile:1
# 3CX Call Control MCP Server. stdio by default:
#   docker run -i --rm -e THREECX_BASE_URL -e THREECX_CLIENT_ID -e THREECX_CLIENT_SECRET ghcr.io/asifrana-com/3cx-call-control-mcp
# HTTP mode: see docs/hosting/docker-compose.md

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# npm 11 from npx: some npm 10 releases fail on this dependency tree.
RUN npx -y npm@11 ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npx -y npm@11 prune --omit=dev --ignore-scripts

FROM node:22-alpine
LABEL org.opencontainers.image.title="3CX Call Control MCP Server" \
      org.opencontainers.image.description="Unofficial MCP server for 3CX: place, transfer and route calls, and update the phonebook. Read-only by default." \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.source="https://github.com/asifrana-com/3cx-call-control-mcp" \
      io.modelcontextprotocol.server.name="com.asifrana/3cx-call-control"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json LICENSE ./
USER node
EXPOSE 3000
ENTRYPOINT ["node", "dist/index.js"]
