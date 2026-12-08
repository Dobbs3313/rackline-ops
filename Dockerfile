# Build and serve Rackline Ops from your own network (OpenShift, Kubernetes, Podman or Docker).
# Uses Red Hat Universal Base Images; runs as a non-root user on port 8080.
#   podman build -t rackline-ops .
#   podman run --rm -p 8080:8080 rackline-ops     # then open http://localhost:8080

FROM registry.access.redhat.com/ubi9/nodejs-22 AS build
COPY --chown=1001:0 . .
RUN npm ci && npm run build && npm run check:offline

FROM registry.access.redhat.com/ubi9/nginx-124
COPY --from=build /opt/app-root/src/dist/index.html .
CMD nginx -g "daemon off;"
