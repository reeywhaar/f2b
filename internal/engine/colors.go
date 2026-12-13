package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sync"
)

// Colors are each jail's color, as a number from 1, given the first time the engine sees the jail
// and kept, in colors.json in the data directory: the same jail is the same color on every chart,
// every range and every browser, and a jail seen later takes the next number without moving
// anybody else's. A number is never given twice, so a jail deleted and made again has its own
// back.
//
// Jails first seen together, as every jail is on the first start, are numbered busiest first:
// the interface's first eight colors are the ones checked against each other, and the busiest
// jails are the ones looked at most.
type Colors struct {
	// Path is the file, or "" to keep the numbers in memory alone.
	Path string

	mu     sync.Mutex
	loaded bool
	of     map[string]int
}

// Number is the number of each of names, numbering those not seen before. known is every jail
// there is to number now, with how many bans each has had, asked only when a name is new, and
// numbered with it: what a jail is numbered does not depend on which request saw it first.
//
// The numbers are there even when they could not be written down, with the error: a chart in
// colors that may be numbered again is better than no chart.
func (c *Colors) Number(names []string, known func() map[string]int64) (map[string]int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var err error
	if !c.loaded {
		c.of, err = c.load()
		c.loaded = err == nil
		if c.of == nil {
			c.of = map[string]int{}
		}
	}
	if slices.ContainsFunc(names, func(n string) bool { _, ok := c.of[n]; return !ok }) {
		all := known()
		for _, n := range names {
			if _, ok := all[n]; !ok {
				all[n] = 0
			}
		}
		fresh := slices.DeleteFunc(slices.Collect(maps.Keys(all)), func(n string) bool { _, ok := c.of[n]; return ok })
		slices.SortFunc(fresh, func(a, b string) int {
			if all[a] != all[b] {
				return int(all[b] - all[a])
			}
			if a < b {
				return -1
			}
			return 1
		})
		next := 0
		for _, v := range c.of {
			next = max(next, v)
		}
		for _, n := range fresh {
			next++
			c.of[n] = next
		}
		if werr := c.save(); werr != nil {
			err = werr
		}
	}
	out := make(map[string]int, len(names))
	for _, n := range names {
		out[n] = c.of[n]
	}
	return out, err
}

func (c *Colors) load() (map[string]int, error) {
	if c.Path == "" {
		return map[string]int{}, nil
	}
	b, err := os.ReadFile(c.Path)
	if errors.Is(err, fs.ErrNotExist) {
		return map[string]int{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading the jails' colors: %w", err)
	}
	of := map[string]int{}
	if err := json.Unmarshal(b, &of); err != nil {
		return nil, fmt.Errorf("reading the jails' colors in %s: %w", c.Path, err)
	}
	return of, nil
}

// save writes the numbers whole, beside the file and then over it.
func (c *Colors) save() error {
	if c.Path == "" {
		return nil
	}
	b, err := json.MarshalIndent(c.of, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(c.Path), 0o755); err != nil {
		return fmt.Errorf("writing the jails' colors: %w", err)
	}
	tmp := c.Path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o644); err != nil {
		return fmt.Errorf("writing the jails' colors: %w", err)
	}
	if err := os.Rename(tmp, c.Path); err != nil {
		return fmt.Errorf("writing the jails' colors: %w", err)
	}
	return nil
}

// colorsOf numbers jails for the interface: every jail it could be asked about is known, the
// ones fail2ban runs and the ones in its history, with their bans.
func (s *Server) colorsOf(ctx context.Context, names []string) map[string]int {
	nums, err := s.Colors.Number(names, func() map[string]int64 {
		all, err := s.History.BanCounts(ctx)
		if err != nil {
			s.Log.Warn("the bans could not be counted for the jails' colors", "error", err.Error())
			all = map[string]int64{}
		}
		if jails, err := s.Daemon.Jails(ctx); err == nil {
			for _, j := range jails {
				if _, ok := all[j.Name]; !ok {
					all[j.Name] = 0
				}
			}
		}
		return all
	})
	if err != nil {
		s.Log.Warn("the jails' colors could not be kept", "error", err.Error())
	}
	return nums
}
