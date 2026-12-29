package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/netip"
	"os"
	"regexp"
	"strconv"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
)

const (
	registrationTTL = 10 * time.Minute
	maxBodyBytes    = 16 << 10
	maxEndpoints    = 32
)

var (
	validCode = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	svc       *dynamodb.Client
	tableName string
)

func init() {
	tableName = os.Getenv("TABLE_NAME")
	if tableName == "" {
		log.Println("TABLE_NAME env var is empty, defaulting to JendRegistry")
		tableName = "JendRegistry"
	}
}

// RegistryItem represents the data stored in DynamoDB
type RegistryItem struct {
	Code      string   `json:"code" dynamodbav:"code"`
	IP        string   `json:"ip" dynamodbav:"ip"`
	Port      int      `json:"port" dynamodbav:"port"`
	Endpoints []string `json:"endpoints,omitempty" dynamodbav:"endpoints,omitempty"` // For candidates
	PublicKey string   `json:"public_key,omitempty" dynamodbav:"public_key,omitempty"`
	ExpiresAt int64    `json:"expires_at" dynamodbav:"expires_at"` // TTL
}

// Handler handles the API Gateway requests
func Handler(ctx context.Context, request events.APIGatewayV2HTTPRequest) (events.APIGatewayV2HTTPResponse, error) {
	method := request.RequestContext.HTTP.Method

	if svc == nil {
		cfg, err := config.LoadDefaultConfig(ctx)
		if err != nil {
			log.Printf("Unable to load registry configuration: %T", err)
			return errorResponse(500, "Registry unavailable"), nil
		}
		svc = dynamodb.NewFromConfig(cfg)
	}

	switch method {
	case "POST":
		sourceIP := request.RequestContext.HTTP.SourceIP
		return handleRegister(ctx, request.Body, sourceIP)
	case "GET", "DELETE":
		code := request.PathParameters["code"]
		if !validCode.MatchString(code) {
			return errorResponse(400, "Invalid code"), nil
		}
		if method == "GET" {
			return handleLookup(ctx, code)
		}
		return handleDeregister(ctx, code)
	default:
		return errorResponse(405, "Method Not Allowed"), nil
	}
}

func handleRegister(ctx context.Context, body string, sourceIP string) (events.APIGatewayV2HTTPResponse, error) {
	if len(body) > maxBodyBytes {
		return errorResponse(413, "Registration too large"), nil
	}

	var item RegistryItem
	if err := json.Unmarshal([]byte(body), &item); err != nil {
		return errorResponse(400, "Invalid JSON body"), nil
	}

	if !validCode.MatchString(item.Code) {
		return errorResponse(400, "Invalid code"), nil
	}
	if item.Port < 1 || item.Port > 65535 || len(item.Endpoints) > maxEndpoints {
		return errorResponse(400, "Invalid port or endpoint count"), nil
	}

	// Auto-detect IP if not provided (useful for NAT)
	if item.IP == "" {
		item.IP = sourceIP
	}

	ip, err := netip.ParseAddr(item.IP)
	if err != nil || ip.Zone() != "" || ip.IsUnspecified() || ip.IsMulticast() {
		return errorResponse(400, "Invalid IP address"), nil
	}

	now := time.Now()
	item.ExpiresAt = now.Add(registrationTTL).Unix()

	av, err := attributevalue.MarshalMap(item)
	if err != nil {
		log.Printf("Failed to marshal item: %T", err)
		return errorResponse(500, "Internal Server Error"), nil
	}

	_, err = svc.PutItem(ctx, &dynamodb.PutItemInput{
		TableName: aws.String(tableName),
		Item:      av,
		// Let DynamoDB arbitrate concurrent registrations, even before TTL cleanup.
		ConditionExpression: aws.String("attribute_not_exists(#code) OR #expires <= :now"),
		ExpressionAttributeNames: map[string]string{
			"#code":    "code",
			"#expires": "expires_at",
		},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":now": &types.AttributeValueMemberN{Value: strconv.FormatInt(now.Unix(), 10)},
		},
	})

	var conflict *types.ConditionalCheckFailedException
	if errors.As(err, &conflict) {
		return errorResponse(409, "Code already in use"), nil
	}
	if err != nil {
		log.Printf("Failed to put item into DynamoDB: %T", err)
		return errorResponse(500, "Failed to save record"), nil
	}

	return events.APIGatewayV2HTTPResponse{
		StatusCode: 200,
		Body:       `{"message": "Registered successfully"}`,
		Headers:    responseHeaders(),
	}, nil
}

func handleLookup(ctx context.Context, code string) (events.APIGatewayV2HTTPResponse, error) {
	out, err := svc.GetItem(ctx, &dynamodb.GetItemInput{
		TableName:      aws.String(tableName),
		ConsistentRead: aws.Bool(true),
		Key: map[string]types.AttributeValue{
			"code": &types.AttributeValueMemberS{Value: code},
		},
	})
	if err != nil {
		log.Printf("Failed to get item: %T", err)
		return errorResponse(500, "Failed to lookup code"), nil
	}

	if out.Item == nil {
		return errorResponse(404, "Code not found"), nil
	}

	var item RegistryItem
	if err := attributevalue.UnmarshalMap(out.Item, &item); err != nil {
		log.Printf("Failed to unmarshal item: %T", err)
		return errorResponse(500, "Internal Server Error"), nil
	}

	// DynamoDB can keep expired records readable for days.
	if item.ExpiresAt <= time.Now().Unix() {
		return errorResponse(404, "Code not found"), nil
	}

	responseBody, _ := json.Marshal(item)
	return events.APIGatewayV2HTTPResponse{
		StatusCode: 200,
		Body:       string(responseBody),
		Headers:    responseHeaders(),
	}, nil
}

func handleDeregister(ctx context.Context, code string) (events.APIGatewayV2HTTPResponse, error) {
	_, err := svc.DeleteItem(ctx, &dynamodb.DeleteItemInput{
		TableName: aws.String(tableName),
		Key: map[string]types.AttributeValue{
			"code": &types.AttributeValueMemberS{Value: code},
		},
	})

	if err != nil {
		log.Printf("Failed to delete item: %T", err)
		return errorResponse(500, "Failed to deregister code"), nil
	}

	return events.APIGatewayV2HTTPResponse{
		StatusCode: 200,
		Body:       `{"message": "Deregistered successfully"}`,
		Headers:    responseHeaders(),
	}, nil
}

func responseHeaders() map[string]string {
	return map[string]string{"Content-Type": "application/json", "Cache-Control": "no-store"}
}

func errorResponse(statusCode int, message string) events.APIGatewayV2HTTPResponse {
	body, _ := json.Marshal(map[string]string{"error": message})
	return events.APIGatewayV2HTTPResponse{
		StatusCode: statusCode,
		Body:       string(body),
		Headers:    responseHeaders(),
	}
}

func main() {
	lambda.Start(Handler)
}
