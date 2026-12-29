FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir /whatsapp && chown node /whatsapp
USER node
CMD ["node", "src/main.js"]
