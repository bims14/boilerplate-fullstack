# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS go-base
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./

FROM go-base AS build
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/ ./cmd/...

FROM go-base AS sandbox-build
COPY . .
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/ ./cmd/sandbox

FROM alpine:3.22 AS runtime-base
RUN apk add --no-cache ca-certificates tzdata wget \
    && adduser -D -u 10001 app \
    && mkdir -p /data/uploads && chown -R app /data
USER app
WORKDIR /app
ENV HTTP_ADDR=:8080 FILES_DIR=/data/uploads
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
    CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
FROM runtime-base AS sandbox
COPY --from=sandbox-build /out/sandbox /usr/local/bin/sandbox
CMD ["sandbox"]

FROM runtime-base AS runtime
COPY --from=build /out/ /usr/local/bin/
CMD ["api"]
