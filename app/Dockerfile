# eComm OS · 单容器镜像：API + 前端构建产物。工具目录通过卷挂载（见 docker-compose.yml）。
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY apps apps
RUN pnpm --filter @ecomm/web build && pnpm --filter @ecomm/api build

FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --prod --filter @ecomm/api
COPY --from=build /app/apps/api/dist apps/api/dist
# 迁移 SQL 随模块源码存放，运行时按包根目录查找
COPY apps/api/src apps/api/src
COPY --from=build /app/apps/web/dist apps/web/dist
WORKDIR /app/apps/api
ENV NODE_ENV=production TOOLS_DIR=/tools WEB_DIST=/app/apps/web/dist API_PORT=3000
EXPOSE 3000
CMD ["node", "dist/main.js"]
