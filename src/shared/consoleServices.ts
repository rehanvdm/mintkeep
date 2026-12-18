// Paths are relative to the partition's console host. The console redirects old paths, so these only need to land on
// the right service.

export interface ConsoleService {
  id: string;
  name: string;
  /** Without leading slash, e.g. "lambda/home". */
  path: string;
  /** e.g. "#/functions". */
  hash?: string;
  /** The URL takes no region. */
  global?: boolean;
  /**
   * First path segments that identify this service in a pasted URL, when they differ from `path`'s first one
   * (e.g. "dynamodbv2" and "dynamodb").
   */
  match?: string[];
  /** A page inside another service, e.g. Load Balancers in EC2. */
  subpage?: boolean;
}

export const CONSOLE_SERVICES: ConsoleService[] = [
  { id: "home", name: "Console home", path: "console/home" },
  { id: "ec2", name: "EC2", path: "ec2/home", hash: "#Home:" },
  { id: "lambda", name: "Lambda", path: "lambda/home", hash: "#/functions" },
  { id: "s3", name: "S3", path: "s3/home", match: ["s3"] },
  { id: "iam", name: "IAM", path: "iam/home", hash: "#/home", global: true, match: ["iam", "iamv2"] },
  { id: "cloudwatch", name: "CloudWatch", path: "cloudwatch/home", hash: "#home:" },
  { id: "logs", name: "CloudWatch Logs", path: "cloudwatch/home", hash: "#logsV2:log-groups", subpage: true },
  { id: "cloudformation", name: "CloudFormation", path: "cloudformation/home", hash: "#/stacks" },
  { id: "dynamodb", name: "DynamoDB", path: "dynamodbv2/home", hash: "#tables", match: ["dynamodbv2", "dynamodb"] },
  { id: "rds", name: "RDS", path: "rds/home", hash: "#databases:" },
  { id: "ecs", name: "ECS", path: "ecs/v2/clusters" },
  { id: "eks", name: "EKS", path: "eks/home", hash: "#/clusters" },
  { id: "ecr", name: "ECR", path: "ecr/private-registry/repositories" },
  { id: "vpc", name: "VPC", path: "vpcconsole/home", hash: "#vpcs:", match: ["vpcconsole", "vpc"] },
  { id: "route53", name: "Route 53", path: "route53/v2/home", hash: "#Dashboard", global: true },
  { id: "cloudfront", name: "CloudFront", path: "cloudfront/v4/home", hash: "#/distributions", global: true },
  { id: "apigateway", name: "API Gateway", path: "apigateway/main/apis" },
  { id: "sqs", name: "SQS", path: "sqs/v3/home", hash: "#/queues" },
  { id: "sns", name: "SNS", path: "sns/v3/home", hash: "#/topics" },
  { id: "stepfunctions", name: "Step Functions", path: "states/home", hash: "#/statemachines", match: ["states"] },
  { id: "eventbridge", name: "EventBridge", path: "events/home", hash: "#/", match: ["events"] },
  { id: "secretsmanager", name: "Secrets Manager", path: "secretsmanager/listsecrets" },
  { id: "ssm", name: "Systems Manager", path: "systems-manager/home", match: ["systems-manager"] },
  { id: "parameters", name: "Parameter Store", path: "systems-manager/parameters", subpage: true },
  { id: "kms", name: "KMS", path: "kms/home", hash: "#/kms/keys" },
  { id: "acm", name: "Certificate Manager", path: "acm/home", hash: "#/certificates/list" },
  { id: "cloudtrail", name: "CloudTrail", path: "cloudtrail/home", hash: "#/events" },
  { id: "config", name: "AWS Config", path: "config/home" },
  { id: "guardduty", name: "GuardDuty", path: "guardduty/home" },
  { id: "securityhub", name: "Security Hub", path: "securityhub/home" },
  { id: "waf", name: "WAF", path: "wafv2/homev2", match: ["wafv2", "waf"] },
  { id: "cognito", name: "Cognito", path: "cognito/v2/idp/user-pools" },
  { id: "billing", name: "Billing", path: "billing/home", hash: "#/", global: true },
  { id: "costexplorer", name: "Cost Explorer", path: "costmanagement/home", hash: "#/cost-explorer", global: true, match: ["costmanagement", "cost-management"] },
  { id: "organizations", name: "Organizations", path: "organizations/v2/home", global: true },
  { id: "sso", name: "IAM Identity Center", path: "singlesignon/home", match: ["singlesignon"] },
  { id: "elasticache", name: "ElastiCache", path: "elasticache/home" },
  { id: "opensearch", name: "OpenSearch", path: "aos/home", match: ["aos", "esv3"] },
  { id: "redshift", name: "Redshift", path: "redshiftv2/home", match: ["redshiftv2", "redshift"] },
  { id: "athena", name: "Athena", path: "athena/home" },
  { id: "glue", name: "Glue", path: "glue/home" },
  { id: "kinesis", name: "Kinesis", path: "kinesis/home" },
  { id: "msk", name: "MSK", path: "msk/home" },
  { id: "mq", name: "Amazon MQ", path: "amazon-mq/home", match: ["amazon-mq"] },
  { id: "sagemaker", name: "SageMaker", path: "sagemaker/home" },
  { id: "bedrock", name: "Bedrock", path: "bedrock/home" },
  { id: "codepipeline", name: "CodePipeline", path: "codesuite/codepipeline/pipelines" },
  { id: "codebuild", name: "CodeBuild", path: "codesuite/codebuild/projects" },
  { id: "codecommit", name: "CodeCommit", path: "codesuite/codecommit/repositories" },
  { id: "codedeploy", name: "CodeDeploy", path: "codesuite/codedeploy/applications" },
  { id: "amplify", name: "Amplify", path: "amplify/apps" },
  { id: "appsync", name: "AppSync", path: "appsync/home" },
  { id: "apprunner", name: "App Runner", path: "apprunner/home" },
  { id: "beanstalk", name: "Elastic Beanstalk", path: "elasticbeanstalk/home", match: ["elasticbeanstalk"] },
  { id: "batch", name: "Batch", path: "batch/home" },
  { id: "efs", name: "EFS", path: "efs/home" },
  { id: "backup", name: "Backup", path: "backup/home" },
  { id: "elb", name: "Load Balancers", path: "ec2/home", hash: "#LoadBalancers:", subpage: true },
  { id: "autoscaling", name: "Auto Scaling groups", path: "ec2/home", hash: "#AutoScalingGroups:", subpage: true },
  { id: "securitygroups", name: "Security groups", path: "ec2/home", hash: "#SecurityGroups:", subpage: true },
  { id: "ses", name: "SES", path: "ses/home" },
  { id: "cloudshell", name: "CloudShell", path: "cloudshell/home" },
  { id: "xray", name: "X-Ray", path: "xray/home" },
  { id: "inspector", name: "Inspector", path: "inspector/v2/home" },
  { id: "macie", name: "Macie", path: "macie/home" },
  { id: "transfer", name: "Transfer Family", path: "transfer/home" },
  { id: "servicequotas", name: "Service Quotas", path: "servicequotas/home" },
  { id: "trustedadvisor", name: "Trusted Advisor", path: "trustedadvisor/home", global: true },
  { id: "health", name: "Health Dashboard", path: "health/home", global: true },
  { id: "support", name: "Support Center", path: "support/home", global: true },
  { id: "resourcegroups", name: "Resource Groups", path: "resource-groups/home", match: ["resource-groups"] },
];

const BY_ID = new Map(CONSOLE_SERVICES.map((s) => [s.id, s]));

export function serviceById(id: string): ConsoleService | undefined {
  return BY_ID.get(id);
}

/** Same first path segment, then the best path / hash match. */
export function serviceForPath(pathname: string, hash = ""): ConsoleService | undefined {
  const path = pathname.replace(/^\/+/, "");
  const segment = path.split("/")[0]?.toLowerCase() ?? "";
  if (!segment) return undefined;
  const score = (s: ConsoleService) =>
    (path.startsWith(s.path) ? 2 : 0) + (s.hash && hash.startsWith(s.hash.replace(/:$/, "")) ? 2 : 0) + (s.subpage ? 0 : 1);
  return CONSOLE_SERVICES.filter((s) => (s.match ?? [s.path.split("/")[0]!]).includes(segment))
    .map((s) => ({ s, score: score(s) }))
    .sort((a, b) => b.score - a.score)[0]?.s;
}
