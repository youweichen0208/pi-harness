source("/code/common.R")
strict_success <- function(d) {
	if (length(unique(d$strict)) < 2) return(list(estimable=FALSE))
	f <- formula_for(d, FALSE, FALSE, "strict")
	tryCatch({
		fit <- glmer(f, data=d, family=binomial(), control=glmerControl(optimizer="bobyqa"))
		coef <- coef(summary(fit))["full",]
		estimate <- coef[["Estimate"]]
		half <- qnorm(0.975) * coef[["Std. Error"]]
		if (!converged(fit) || !is.finite(half)) return(list(estimable=FALSE))
		list(estimable=TRUE, logOdds=estimate, lower=estimate-half, upper=estimate+half, singular=isSingular(fit))
	}, error=function(e) list(estimable=FALSE))
}
analyze <- function(settings) {
	components <- make_data(settings$components)
	result <- list(factors=evaluate(components, TRUE, FALSE, settings$confidence))
	if (!settings$interim) {
		pair <- make_data(settings$h1)
		result$pair <- evaluate(pair, FALSE, FALSE, settings$confidence)
		result$orderFactors <- evaluate(components, TRUE, TRUE, settings$confidence)
		result$orderPair <- evaluate(pair, FALSE, TRUE, settings$confidence)
		result$strict <- strict_success(pair)
	}
	result
}
cat(toJSON(analyze(inputs), auto_unbox=TRUE, digits=15, na="null", null="null"))
