package update

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/darkprince558/jend/internal/config"
	"golang.org/x/mod/semver"
)

const (
	githubRepo   = "darkprince558/JEND"
	githubAPIURL = "https://api.github.com/repos/" + githubRepo + "/releases/latest"
)

type ghAsset struct {
	Name   string `json:"name"`
	Digest string `json:"digest"`
	Size   int64  `json:"size"`
}

type ghRelease struct {
	Assets     []ghAsset `json:"assets"`
	TagName    string    `json:"tag_name"`
	Draft      bool      `json:"draft"`
	Prerelease bool      `json:"prerelease"`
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
	go checkForUpdate(Client(3*time.Second), time.Now().Unix())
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
		if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&release) == nil && !release.Draft && !release.Prerelease && semver.IsValid(normal(release.TagName)) && semver.Prerelease(normal(release.TagName)) == "" {
			cache.LatestVersion = release.TagName
		}
	}
	cache.LastUpdateCheck = now
	_ = saveCache(path, cache)
}

// GetUpdateNotice returns an update notice string if a new version is available, relative to the current version.
// If no update is available or the current version is "dev", returns an empty string.
func GetUpdateNotice(currentVersion string) string {
	if !semver.IsValid(normal(currentVersion)) {
		return ""
	}

	_, cfg, err := readCache()
	if err != nil || cfg.LatestVersion == "" {
		return ""
	}

	current, latest := normal(currentVersion), normal(cfg.LatestVersion)
	if semver.IsValid(latest) && semver.Prerelease(latest) == "" && semver.Compare(latest, current) > 0 {
		command := "jend update"
		if path, err := os.Executable(); err == nil {
			if resolved, err := filepath.EvalSymlinks(path); err == nil {
				if manager := ManagerCommand(resolved); manager != "" {
					command = manager
				}
			}
		}
		return fmt.Sprintf("\n  JEND %s is available. Update with %s.\n", latest, command)
	}
	return ""
}
