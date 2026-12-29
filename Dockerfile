FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir /whatsapp /midias && chown node /whatsapp /midias
USER node
CMD ["node", "src/main.js"]
