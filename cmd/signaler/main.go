package main

import (
	"fmt"
	"log"
	"net/http"
	"os"

	"github.com/darkprince558/jend/internal/signaling"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	hub := signaling.NewHub()
	go hub.Run()

	http.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		signaling.ServeWs(hub, w, r)
	})

	addr := os.Getenv("JEND_BIND") + ":" + port
	fmt.Printf("JEND Signaling Server running on %s\n", addr)
	if err := http.ListenAndServe(addr, nil); err != nil {
		log.Fatal("ListenAndServe: ", err)
	}
}
