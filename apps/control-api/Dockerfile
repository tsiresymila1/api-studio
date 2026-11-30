FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.0.0 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages ./packages
COPY apps/control-api ./apps/control-api
RUN pnpm install --frozen-lockfile
EXPOSE 8787
CMD ["pnpm", "--filter", "control-api", "start"]
