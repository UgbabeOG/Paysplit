package migrations

import "embed"

// Files contains the SQL migrations shared by the Go and legacy TypeScript launchers.
//
//go:embed *.up.sql
var Files embed.FS
