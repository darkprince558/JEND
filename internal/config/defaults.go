package config

import (
	"time"
)

// AWS / Infrastructure Defaults
const (
	DefaultRegion     = "us-east-1"
	DefaultSTUNServer = "stun:stun.l.google.com:19302"
)

// Transfer Tuning
const (
	ChunkSize          = 1024 * 64         // 64KB data chunks
	MaxS3FileSize      = 200 * 1024 * 1024 // 200MB S3 upload limit
	ParallelThreshold  = 100 * 1024 * 1024 // 100MB threshold for parallel download
	MaxTextSize        = 1 * 1024 * 1024   // 1MB text content limit
	DefaultConcurrency = 4                 // Default parallel QUIC streams
)

// Network
const (
	MaxConnectionRetries         = 10
	DefaultLocalDiscoveryTimeout = 2 * time.Second
)
