package auth

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/cognitoidentity"
	"github.com/aws/aws-sdk-go-v2/service/cognitoidentity/types"
)

// Only extract an endpoint region from a well-formed Cognito identifier.
var cognitoID = regexp.MustCompile("^[a-z]{2}(-[a-z0-9]+)+-[0-9]+:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

// CognitoProvider implements aws.CredentialsProvider for unauthenticated identities.
type CognitoProvider struct {
	Client         *cognitoidentity.Client
	IdentityPoolID string
	identityID     string // Cached Identity ID
}

// NewCognitoProvider uses the pool's region without changing the region of
// other clients (such as S3) that use the same configuration.
func NewCognitoProvider(cfg aws.Config, poolID string) *CognitoProvider {
	if cognitoID.MatchString(poolID) {
		cfg.Region, _, _ = strings.Cut(poolID, ":")
	}
	return &CognitoProvider{
		Client:         cognitoidentity.NewFromConfig(cfg),
		IdentityPoolID: poolID,
	}
}

// Retrieve returns short-lived credentials for the configured identity pool.
func (p *CognitoProvider) Retrieve(ctx context.Context) (aws.Credentials, error) {
	if !cognitoID.MatchString(p.IdentityPoolID) {
		return aws.Credentials{}, errors.New("invalid JEND_IDENTITY_POOL_ID. Expected region:UUID")
	}
	if p.identityID == "" {
		out, err := p.Client.GetId(ctx, &cognitoidentity.GetIdInput{
			IdentityPoolId: aws.String(p.IdentityPoolID),
		})
		if err != nil {
			var missing *types.ResourceNotFoundException
			if errors.As(err, &missing) {
				return aws.Credentials{}, errors.New("Cognito identity pool not found. Check JEND_IDENTITY_POOL_ID and its region")
			}
			return aws.Credentials{}, fmt.Errorf("getting Cognito identity: %w", err)
		}
		if out == nil || !cognitoID.MatchString(aws.ToString(out.IdentityId)) {
			return aws.Credentials{}, errors.New("Cognito returned a missing or invalid identity ID")
		}
		p.identityID = aws.ToString(out.IdentityId)
	}

	out, err := p.Client.GetCredentialsForIdentity(ctx, &cognitoidentity.GetCredentialsForIdentityInput{
		IdentityId: aws.String(p.identityID),
	})
	if err != nil {
		return aws.Credentials{}, fmt.Errorf("getting Cognito credentials: %w", err)
	}

	if out == nil || out.Credentials == nil {
		return aws.Credentials{}, errors.New("Cognito returned no credentials")
	}
	c := out.Credentials
	if strings.TrimSpace(aws.ToString(c.AccessKeyId)) == "" ||
		strings.TrimSpace(aws.ToString(c.SecretKey)) == "" ||
		strings.TrimSpace(aws.ToString(c.SessionToken)) == "" ||
		!aws.ToTime(c.Expiration).After(time.Now()) {
		return aws.Credentials{}, errors.New("Cognito returned incomplete or expired credentials")
	}

	return aws.Credentials{
		AccessKeyID:     aws.ToString(c.AccessKeyId),
		SecretAccessKey: aws.ToString(c.SecretKey),
		SessionToken:    aws.ToString(c.SessionToken),
		Source:          "CognitoIdentity",
		CanExpire:       true,
		Expires:         aws.ToTime(c.Expiration),
	}, nil
}
