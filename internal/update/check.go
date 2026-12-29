package update

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/darkprince558/jend/internal/config"
	"golang.org/x/mod/semver"
)

const (
	githubRepo   = "darkprince558/JEND"
	githubAPIURL = "https://api.github.com/repos/" + githubRepo + "/releases/latest"
)

type ghRelease struct {
	TagName string `json:"tag_name"`
}

// Keep update metadata separate from settings. A slow check must never
// overwrite a concurrent configuration change or copy relay credentials.
type updateCache struct {
	LastUpdateCheck int64  `json:"last_update_check"`
	LatestVersion   string `json:"latest_version"`
}

func readCache() (string, updateCache, error) {
	path, err := config.GetConfigPath()
	if err != nil {
		return "", updateCache{}, err
	}
	path = filepath.Join(filepath.Dir(path), "update-cache.json")
	var cache updateCache
	data, err := os.ReadFile(path)
	if err == nil && json.Unmarshal(data, &cache) == nil {
		return path, cache, nil
	}
	// Older clients stored the last successful check in config.json.
	cfg, err := config.Load()
	if err != nil {
		return "", updateCache{}, err
	}
	return path, updateCache{cfg.LastUpdateCheck, cfg.LatestVersion}, nil
}

func saveCache(path string, cache updateCache) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".update-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(cache)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func CheckBackgroundAsync() {
	go checkForUpdate(&http.Client{Timeout: 3 * time.Second}, time.Now().Unix())
}

func checkForUpdate(client *http.Client, now int64) {
	path, cache, err := readCache()
	if err != nil || now-cache.LastUpdateCheck < 86400 {
		return
	}
	resp, err := client.Get(githubAPIURL)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		var release ghRelease
		if json.NewDecoder(resp.Body).Decode(&release) == nil && semver.IsValid("v"+strings.TrimPrefix(release.TagName, "v")) {
			cache.LatestVersion = release.TagName
		}
	}
	cache.LastUpdateCheck = now
	_ = saveCache(path, cache)
}

// GetUpdateNotice returns an update notice string if a new version is available, relative to the current version.
// If no update is available or the current version is "dev", returns an empty string.
func GetUpdateNotice(currentVersion string) string {
	if currentVersion == "dev" {
		return ""
	}

	_, cfg, err := readCache()
	if err != nil || cfg.LatestVersion == "" {
		return ""
	}

	// Normalize
	current := currentVersion
	if !strings.HasPrefix(current, "v") {
		current = "v" + current
	}
	latest := cfg.LatestVersion
	if !strings.HasPrefix(latest, "v") {
		latest = "v" + latest
	}

	// Very simple check: if the latest version from our cache is different, notify.
	// Since we only query /releases/latest, it shouldn't go backwards.
	if semver.IsValid(latest) && semver.Compare(latest, current) > 0 {
		return fmt.Sprintf("\n  \033[36m\033[1mA new version of JEND is available! (%s)\033[0m\n  Run \033[1mjend update\033[0m to install it.\n", latest)
	}

	return ""
}
