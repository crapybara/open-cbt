FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public

ENV HOST=0.0.0.0
ENV PORT=4321
ENV STUDY_DATA_DIR=/app/data
EXPOSE 4321
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
