


FROM node:20-alpine AS build
WORKDIR /app

COPY services/discord-bot/package*.json ./
RUN npm ci

COPY services/discord-bot/tsconfig.json ./
COPY services/discord-bot/src ./src
RUN npm run build

RUN npm prune --production



FROM node:20-alpine
WORKDIR /app




RUN apk add --no-cache openssh-client

RUN addgroup -S app && adduser -S app -G app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json


COPY config/bot ./config/bot
ENV BOT_CONFIG_DIR=/app/config/bot

USER app
EXPOSE 8080

CMD ["node", "dist/index.js"]
