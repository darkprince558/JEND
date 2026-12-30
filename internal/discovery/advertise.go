package discovery

import (
	"context"
	"fmt"
)

// StartAdvertising announces the JEND service on the local network.
// It uses mDNS (primary) and a TCP scan listener (fallback) for discovery.
// It returns a shutdown function that should be called when advertising is no longer needed.
func StartAdvertising(port int, code string) (func(), error) {
	return StartAdvertisingContext(context.Background(), port, code)
}

// StartAdvertisingContext retains registry registration for legacy callers.
func StartAdvertisingContext(ctx context.Context, port int, code string) (func(), error) {
	return advertise(ctx, port, code, true)
}

// AdvertiseLAN never sends the discovery ID to the retired AWS registry.
func AdvertiseLAN(port int, code string) (func(), error) {
	return advertise(context.Background(), port, code, false)
}

func advertise(ctx context.Context, port int, code string, register bool) (func(), error) {
	// Instance name: "JendSender-<Hash[:8]>"
	codeHash := ComputeHash(code)
	instanceName := fmt.Sprintf("JendSender-%s", codeHash[:8])

	// TXT record holds the full hash for the receiver to verify
	txt := []string{fmt.Sprintf("hash=%s", codeHash)}

	shutdownMdns, err := NewMDNSProvider().Advertise(
		instanceName,
		ServiceType,
		"local.",
		port,
		txt,
	)
	if err != nil {
		fmt.Printf("Warning: mDNS advertising failed: %v\n", err)
	}

	// Start subnet scan listener (fallback when mDNS is blocked)
	scanShutdown, scanErr := StartScanListener(code)
	if scanErr != nil {
		fmt.Printf("Warning: Scan listener failed: %v\n", scanErr)
	}

	// Registration failure still permits local discovery.
	if register && RegistryEnabled() {
		if err := NewRegistryClient().RegisterContext(ctx, code, "", port, nil); err != nil {
			fmt.Printf("Warning: Cloud registration failed: %v\n", err)
		}

	}
	shutdown := func() {
		if shutdownMdns != nil {
			shutdownMdns()
		}
		if scanShutdown != nil {
			scanShutdown()
		}
	}
	return shutdown, nil
}

// RegisterWithCloud registers the instance with the global AWS registry.
func RegisterWithCloud(code string, ip string, port int) error {
	client := NewRegistryClient()
	return client.Register(code, ip, port, nil)
}
