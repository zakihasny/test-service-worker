FROM node:22-alpine AS dependencies
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.19.0 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:22-alpine
WORKDIR /app
# Allow the unprivileged application user to bind port 80.
RUN apk add --no-cache libcap && setcap cap_net_bind_service=+ep /usr/local/bin/node
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node migrations ./migrations
USER node
ENV NODE_ENV=production PORT=80 HOST=0.0.0.0
EXPOSE 80
# APP_ROLE selects Web (default) or Worker. Cron/bootstrap use explicit commands.
# No image-level HTTP healthcheck because Worker and Cron do not listen on HTTP.
CMD ["node", "src/start.js"]
