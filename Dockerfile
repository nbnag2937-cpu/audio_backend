FROM node:20-alpine

RUN apk add --no-cache openssl

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma
RUN npm install

ARG CACHEBUST=1
RUN echo "Cache bust: $CACHEBUST"

COPY . .
RUN npx prisma generate

EXPOSE 4000

# Tu dong them bang/cot moi truoc khi chay (db push khong xoa du lieu, se tu choi neu co nguy co mat)
CMD ["sh", "-c", "npx prisma db push --skip-generate; npm run dev"]