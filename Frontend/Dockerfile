# TicketX web app: the built React app, served by nginx.
#
#   docker build -t ticketx-frontend Frontend
#   docker run -p 8080:8080 -e BACKEND_URL=http://host.docker.internal:4000 ticketx-frontend
#
# nginx also forwards /api, /health and /socket.io to BACKEND_URL, so the
# browser sees one origin, as with Vite in development: no CORS, and the
# refresh-token cookie just works.
#
# To call an API hosted on another domain instead, build with
#   --build-arg VITE_API_URL=https://api.example.com
# (the backend then needs CORS_ORIGIN set to this site and cross-site cookies).

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

FROM nginx:1.29-alpine
# Where the API is, and the port to listen on (platforms often set PORT).
ENV BACKEND_URL=http://backend:4000 \
    PORT=8080 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
# The nginx image fills ${BACKEND_URL} and ${PORT} into this at start.
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT}/ || exit 1
