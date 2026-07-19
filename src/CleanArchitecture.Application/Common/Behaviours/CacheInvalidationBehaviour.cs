using CleanArchitecture.Application.Common.Interfaces;
using MediatR;
using Microsoft.Extensions.Caching.Distributed;

namespace CleanArchitecture.Application.Common.Behaviours;

public class CacheInvalidationBehaviour<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse>
    where TRequest : notnull
{
    private readonly IDistributedCache _cache;

    public CacheInvalidationBehaviour(IDistributedCache cache)
    {
        _cache = cache;
    }

    public async Task<TResponse> Handle(TRequest request, RequestHandlerDelegate<TResponse> next, CancellationToken cancellationToken)
    {
        var response = await next();

        if (request is IInvalidatesCache invalidator)
        {
            foreach (var key in invalidator.InvalidatedCacheKeys)
                await _cache.RemoveAsync(key, cancellationToken);
        }

        return response;
    }
}
