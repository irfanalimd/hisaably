package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/irfanalimd/hisably/internal/api"
	"github.com/irfanalimd/hisably/internal/auth"
	"github.com/irfanalimd/hisably/internal/config"
	"github.com/irfanalimd/hisably/internal/db"
	"github.com/irfanalimd/hisably/internal/gitsync"
	"github.com/irfanalimd/hisably/internal/market"
	"github.com/irfanalimd/hisably/internal/ocr"
	"github.com/irfanalimd/hisably/internal/vault"
	"github.com/irfanalimd/hisably/internal/web"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "invite" {
		runInviteCLI(os.Args[2:])
		return
	}

	cfg := config.Load()
	ctx := context.Background()

	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("[hisably] database connection failed: %v", err)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		log.Fatalf("[hisably] database migration failed: %v", err)
	}

	authSvc := auth.NewService(pool, cfg.SessionSecret)
	gitSyncSvc := gitsync.NewService(pool, cfg.GitHubSyncToken, cfg.GitHubDataRepo, cfg.GitHubDataRepoBranch)
	vaultSvc := vault.NewService(pool, gitSyncSvc)
	ocrSvc := ocr.NewService(cfg.ServerOCREnabled)
	marketSvc := market.NewService()

	// Bootstrap private GitHub encrypted data repository (auto-creates if missing when token is set)
	syncStatus := gitSyncSvc.Bootstrap(ctx)
	if syncStatus.Configured {
		log.Printf("[hisably] encrypted vault sync active -> %s (private=%v, autoCreated=%v, nightly=%s)",
			syncStatus.Repo, syncStatus.IsPrivate, syncStatus.AutoCreated, syncStatus.NightlySchedule)
	} else {
		log.Printf("[hisably] encrypted GitHub vault sync not yet configured (configure via GITHUB_SYNC_TOKEN or Admin Settings)")
	}

	schedulerCtx, cancelScheduler := context.WithCancel(ctx)
	defer cancelScheduler()
	gitSyncSvc.StartNightlyScheduler(schedulerCtx)

	ocrCaps := ocrSvc.Capabilities()
	log.Printf("[hisably] server fallback extractors: pdf=%v image=%v", ocrCaps.PDF, ocrCaps.Image)

	srv := api.NewServer(cfg, authSvc, vaultSvc, gitSyncSvc, ocrSvc, marketSvc, web.Handler())
	httpServer := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       45 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		log.Printf("[hisably] listening on http://0.0.0.0:%s", cfg.Port)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[hisably] server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	log.Println("[hisably] shutting down gracefully...")
	_ = httpServer.Shutdown(shutdownCtx)
}

func runInviteCLI(args []string) {
	fs := flag.NewFlagSet("invite", flag.ExitOnError)
	note := fs.String("note", "CLI invite", "Optional note for invite")
	uses := fs.Int("uses", 1, "Maximum uses")
	days := fs.Int("days", 7, "Expiry in days (0 for never)")
	_ = fs.Parse(args)

	cfg := config.Load()
	ctx := context.Background()
	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		log.Fatalf("database migration failed: %v", err)
	}

	authSvc := auth.NewService(pool, cfg.SessionSecret)
	inv, err := authSvc.CreateInvite(ctx, nil, *note, *uses, *days)
	if err != nil {
		log.Fatalf("create invite failed: %v", err)
	}
	fmt.Printf("Invite Code: %s (max uses: %d)\n", inv.Code, inv.MaxUses)
}
