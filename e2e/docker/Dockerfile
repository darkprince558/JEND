FROM golang:alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY pkg/ pkg/
RUN go build -mod=readonly -o /jend ./cmd/jend

FROM alpine:3.22
RUN apk add --no-cache iproute2 iproute2-tc
COPY --from=build /jend /usr/local/bin/jend
CMD ["tail", "-f", "/dev/null"]
