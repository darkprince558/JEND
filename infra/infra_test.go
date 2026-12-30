package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/aws/aws-cdk-go/awscdk/v2"
	"github.com/aws/aws-cdk-go/awscdk/v2/assertions"
	"github.com/aws/jsii-runtime-go"
)

// Exercise the synthesized deployment contract without AWS access or built Lambdas.
// This checks the template, not the availability of a deployed pool or bucket.
func TestDeploymentContract(t *testing.T) {
	dir := t.TempDir()
	for _, sub := range []string{"infra", "bin"} {
		if err := os.Mkdir(filepath.Join(dir, sub), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"registry.zip", "turn-auth.zip"} {
		if err := os.WriteFile(filepath.Join(dir, "bin", name), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	old, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(filepath.Join(dir, "infra")); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := os.Chdir(old); err != nil {
			t.Error(err)
		}
	}()
	defer jsii.Close()

	app := awscdk.NewApp(&awscdk.AppProps{Outdir: jsii.String(filepath.Join(dir, "out"))})
	stack := NewInfraStack(app, "Test", &InfraStackProps{StackProps: awscdk.StackProps{
		Env: &awscdk.Environment{Account: jsii.String("111111111111"), Region: jsii.String("us-east-1")},
	}})
	template := assertions.Template_FromStack(stack, nil)
	template.HasResourceProperties(jsii.String("AWS::DynamoDB::Table"), map[string]any{
		"TimeToLiveSpecification": map[string]any{"AttributeName": "expires_at", "Enabled": true},
	})
	pool := template.GetResourceId(jsii.String("AWS::Cognito::IdentityPool"), map[string]any{"Properties": map[string]any{
		"AllowUnauthenticatedIdentities": true,
	}})
	bucket := template.GetResourceId(jsii.String("AWS::S3::Bucket"), map[string]any{"Properties": map[string]any{
		"PublicAccessBlockConfiguration": map[string]any{
			"BlockPublicAcls": true, "BlockPublicPolicy": true, "IgnorePublicAcls": true, "RestrictPublicBuckets": true,
		},
		"LifecycleConfiguration": map[string]any{
			"Rules": []any{map[string]any{"ExpirationInDays": 1, "Status": "Enabled"}},
		},
	}})
	// A stale hardcoded ID must never satisfy the deployment output checks.
	for key, id := range map[string]*string{"IdentityPoolId": pool, "TransferBucketName": bucket} {
		template.HasOutput(jsii.String(key), map[string]any{"Value": map[string]any{"Ref": id}})
	}
	api := template.GetResourceId(jsii.String("AWS::ApiGatewayV2::Api"), map[string]any{"Properties": map[string]any{"ProtocolType": "HTTP"}})
	template.HasOutput(jsii.String("ApiEndpoint"), map[string]any{"Value": map[string]any{"Fn::GetAtt": []any{api, "ApiEndpoint"}}})
}
