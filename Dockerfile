FROM node:22-bookworm-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data/backups

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV BACKUP_DIR=/app/data/backups
ENV SEED_DEMO_IF_EMPTY=1

EXPOSE 3000

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
