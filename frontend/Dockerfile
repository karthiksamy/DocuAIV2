# ---------- Builder ----------
FROM node:20-bullseye AS builder

WORKDIR /app

# Copy only deps first (for caching)
COPY package*.json ./

# Make npm more stable
RUN npm config set registry https://registry.npmjs.org/ \
 && npm config set strict-ssl false \
 && npm config set fetch-retries 5 \
 && npm config set fetch-retry-mintimeout 20000 \
 && npm config set fetch-retry-maxtimeout 120000 \
 && npm config set maxsockets 1 \
 && npm cache clean --force

# Install deps (with retry safety) — loglevel=error suppresses deprecation warnings
RUN npm install --loglevel=error || npm install --loglevel=error

# Copy rest of code
COPY . .

ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL

RUN npm run build

# ---------- Runtime ----------
FROM nginx:alpine

COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
