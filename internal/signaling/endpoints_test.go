package signaling

import "testing"

func TestLegacyEndpoints(t *testing.T) {
	t.Setenv("JEND_MQTT_ENDPOINT", "")
	t.Setenv("JEND_IOT_ENDPOINT", "")
	t.Setenv("JEND_IDENTITY_POOL_ID", "")
	if _, err := NewIoTClient(t.Context(), "offline"); err == nil {
		t.Fatal("unexpected legacy defaults")
	}
	h := "test-ats.iot.eu-west-2.amazonaws.com"
	if r, err := iotRegion(h, "pool"); err != nil || r != "eu-west-2" {
		t.Fatal(r, err)
	}
	for _, host := range []string{"", "wss://" + h, h + ".invalid", h + "/path", h + "@example.org", h + ".cn"} {
		if _, err := iotRegion(host, "pool"); err == nil {
			t.Fatal(host)
		}
	}
}
