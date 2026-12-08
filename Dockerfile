FROM golang:1.25-alpine AS builder
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY backend ./backend
COPY migrations ./migrations
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/paysplit-api ./backend/cmd/api

FROM gcr.io/distroless/base-debian12:nonroot
WORKDIR /app
ENV APP_ENV=production
ENV PORT=8080

COPY --from=builder /out/paysplit-api /app/paysplit-api

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD ["/app/paysplit-api", "healthcheck"]

ENTRYPOINT ["/app/paysplit-api"]
